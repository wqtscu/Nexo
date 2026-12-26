import AppKit
import CryptoKit
import SwiftUI

@main
struct BatteryEISSelectionTests {
    static func check(_ condition: Bool, _ detail: String) throws {
        if !condition { throw NSError(domain: "BatteryEISTest", code: 1, userInfo: [NSLocalizedDescriptionKey:detail]) }
    }

    static func digest(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    @MainActor static func expectFailure(_ fragment: String, _ action: () async throws -> Void) async throws {
        do { try await action() } catch {
            try check(error.localizedDescription.contains(fragment), "Unexpected error: " + error.localizedDescription)
            return
        }
        throw StoreSelectedInputs.issue("Expected rejection: " + fragment)
    }

    @MainActor static func render(_ review: BatteryEISReview, choice: String, to url: URL) async throws {
        let view = BatteryEISSamplePicker(review: review, selection: .constant(choice))
            .padding(20).frame(width: 440, height: 112).background(Color.white).preferredColorScheme(.light)
        let frame = NSRect(x: 0, y: 0, width: 440, height: 112)
        let window = NSWindow(contentRect: frame, styleMask: .borderless, backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        let host = NSHostingView(rootView: view)
        window.contentView = host
        host.frame = frame
        defer { window.contentView = nil; window.close() }
        try await Task.sleep(nanoseconds: 150_000_000)
        host.layoutSubtreeIfNeeded()
        host.displayIfNeeded()
        try check(!window.isVisible, "Offscreen host became visible")
        guard let image = host.bitmapImageRepForCachingDisplay(in: host.bounds) else { throw CocoaError(.fileWriteUnknown) }
        host.cacheDisplay(in: host.bounds, to: image)
        guard let png = image.representation(using: .png, properties: [:]) else { throw CocoaError(.fileWriteUnknown) }
        try png.write(to: url)
    }

    @MainActor static func verify() async throws {
        let env = ProcessInfo.processInfo.environment
        guard let root = env["VOLTF_ROOT"], let native = env["VOLTF_NATIVE_DATA"], CommandLine.arguments.count == 2 else {
            throw StoreSelectedInputs.issue("Use the isolated battery EIS test runner.")
        }
        let out = URL(fileURLWithPath: CommandLine.arguments[1])
        let fixture = out.deletingLastPathComponent()
        try check(fixture.deletingLastPathComponent().path == "/private/tmp" && fixture.lastPathComponent.hasPrefix("nexo-eis-test.") &&
                  fixture.appendingPathComponent("native").path == native && out.lastPathComponent == "results", "Expected isolated test directories")
        let publicFile = URL(fileURLWithPath: root).appendingPathComponent("resources/samples/keysight_eis.csv")
        let data = try Data(contentsOf: publicFile)
        let expected = "b0d0666d0f2671e7c402c1170137f065cc59f720cda39316ab0b7cfb58c1f052"
        try check(digest(data) == expected, "Public fixture has changed")
        let lines = String(decoding: data, as: UTF8.self).split(whereSeparator: \.isNewline)
        let one = out.appendingPathComponent("single.csv")
        // A different cell proves the single-file path never silently substitutes ID01.
        let single = ([String(lines[0])] + lines.filter { $0.hasPrefix("ID02,") }.map(String.init)).joined(separator: "\n") + "\n"
        try Data(single.utf8).write(to: one)

        NSApplication.shared.setActivationPolicy(.prohibited)
        let model = WorkspaceModel()
        try check(model.dataRoot?.standardizedFileURL.path == URL(fileURLWithPath: native).standardizedFileURL.path, "Unexpected native data root")
        await model.start()
        defer { model.bridge?.stop(waitForExit: true) }
        try check(model.offline && model.startupIssue == nil, model.startupIssue ?? "Expected offline workspace")
        let scratch = URL(fileURLWithPath: native), n = model.notebook
        let project = try await n.rpc("notebookProjectCreate", ["name":"公开 EIS 样品选择测试"]).string("id")
        try check(!project.isEmpty, "Project was not created")
        let options = ["x":"frequency_Hz", "y":"z_real_Ohm", "z":"z_imag_Ohm", "imaginary":"Z″", "circuit":"仅绘图"]
        let batch = try await BatteryToolInputs.inspect([publicFile], tool: "eis", snapshotRoot: scratch, notebook: n)
        guard let multi = batch.firstReview else { throw StoreSelectedInputs.issue("Missing EIS review") }
        try check(batch.preview.int("rows") == 132 && multi.digest == expected && multi.column == "cell_id", "Wrong input preview")
        try check(multi.samples.map(\.id) == ["ID01","ID02","ID03"] && multi.samples.map(\.rows) == [44,44,44], "Wrong choices")
        try check(multi.scope("").contains("3 个样品，共 132 行") && multi.scope("").contains("选择一个样品后运行"), "Missing selection instruction")
        try check(!batch.permits("") && !batch.permits("missing") && batch.permits("ID01"), "Incorrect run-button gate")
        func run(_ inputs: BatteryToolInputs, _ url: URL, _ choice: String) async throws -> [String:Any] {
            try await inputs.run(url, selection: choice, options: options, project: project, record: "", revision: 0, notebook: n)
        }
        func records() async throws -> [[String:Any]] {
            try await n.rpc("notebookState", ["project_id":project]).objects("records")
        }
        let before = try await records().count
        try await expectFailure("选择") { _ = try await run(batch, publicFile, "") }
        try await expectFailure("选择") { _ = try await run(batch, publicFile, "missing") }
        try await expectFailure("单独打开") { _ = try await BatteryToolInputs.inspect([one,publicFile], tool: "eis", snapshotRoot: scratch, notebook: n) }
        try check(try await records().count == before, "Rejected runs wrote a record or asset")
        try await render(multi, choice: "", to: out.appendingPathComponent("multi-unselected.png"))
        try await render(multi, choice: "ID01", to: out.appendingPathComponent("multi-ID01.png"))

        func saveEvidence(_ result: [String:Any], _ tag: String, _ id: String, _ total: Int) async throws {
            let scoped = result.string("sampleDescription")
            try check(scoped.contains("样品 \(id) · 44 / \(total) 行") && scoped.contains("未进行等效电路拟合") &&
                      scoped.contains("频率 Hz，阻抗 Ω") && scoped.contains("源文件虚部为 Z″") && scoped.contains("Nyquist 纵轴为 −Z″"), "Incorrect result-card explanation")
            let saved = result.object("record"), report = result.object("report")
            try check(report.object("metrics").isEmpty && report.object("options").string("circuit") == "仅绘图", "Unexpected fit")
            let state = try await records()
            guard let reopened = state.first(where: { $0.string("id") == saved.string("id") }) else { throw StoreSelectedInputs.issue("Missing saved record") }
            let payload = reopened.object("payload")
            try check((payload.object("batteryAnalysis") as NSDictionary).isEqual(to: report), "Reopened record differs")
            let ids = Set(payload["attachment_ids"] as? [String] ?? [])
            let folder = out.appendingPathComponent(tag, isDirectory: true)
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false)
            var names = Set<String>()
            for entry in state where ids.contains(entry.string("id")) {
                let asset = try await n.rpc("labOpenRecordAsset", ["project_id":project, "id":entry.string("id")])
                let name = asset.string("name")
                let key: String
                if name.hasSuffix(" · figure.png") { key = "figure.png" }
                else if name.hasSuffix(" · figure.svg") { key = "figure.svg" }
                else if name.hasSuffix(" · impedance.csv") { key = "impedance.csv" }
                else if name.hasSuffix(" · report.json") { key = "report.json" }
                else if name == report.object("input").string("name") { key = "input.csv" }
                else { throw StoreSelectedInputs.issue("Unexpected attachment: " + name) }
                try FileManager.default.copyItem(at: URL(fileURLWithPath: asset.string("path")), to: folder.appendingPathComponent(key))
                names.insert(key)
            }
            try check(names == ["input.csv","figure.png","figure.svg","impedance.csv","report.json"], "Incomplete or fitted attachment set")
            let archived = try JSONSerialization.jsonObject(with: Data(contentsOf: folder.appendingPathComponent("report.json"))) as? NSDictionary
            try check(archived?.isEqual(to: report) == true, "Archived report differs")
        }

        let id01 = try await run(batch, publicFile, "ID01")
        let id02 = try await run(batch, publicFile, "ID02")
        // Reopen both after switching the selection on the same reviewed file.
        try await saveEvidence(id01, "selected", "ID01", 132)
        try await saveEvidence(id02, "switched", "ID02", 132)
        let only = try await BatteryToolInputs.inspect([one], tool: "eis", snapshotRoot: scratch, notebook: n)
        guard let singleReview = only.firstReview else { throw StoreSelectedInputs.issue("Missing single review") }
        try check(!singleReview.requiresChoice && only.permits("") && singleReview.sample(for: "")?.id == "ID02", "Single sample requires a choice")
        try await render(singleReview, choice: "", to: out.appendingPathComponent("single.png"))
        try await saveEvidence(run(only, one, ""), "single", "ID02", 44)
        try check(digest(try Data(contentsOf: one)) == digest(Data(single.utf8)), "Single source modified")
        let mutated = out.appendingPathComponent("changed.csv")
        try data.write(to: mutated)
        let old = try await BatteryToolInputs.inspect([mutated], tool: "eis", snapshotRoot: scratch, notebook: n)
        try Data(single.utf8).write(to: mutated)
        try await expectFailure("已变化") { _ = try await run(old, mutated, "ID01") }
        try check(digest(try Data(contentsOf: publicFile)) == expected, "Public source modified")

        let twoIDs = out.appendingPathComponent("explicit-ids.tsv")
        try Data("cell_id\tsample_id\tf\n01\tA\t1\n01\tB\t2\n02\tC\t3\n".utf8).write(to: twoIDs)
        let both = try await BatteryEISReview.capture(twoIDs, root: scratch)
        defer { both.copy.release() }
        try check(both.review.samples.map(\.id) == ["01","02"], "Text IDs lost leading zero")
        try await expectFailure("仍包含多个") { _ = try await BatteryEISReview.capture(twoIDs, root: scratch, reviewed: both.review, selection: "01") }

        let quoted = out.appendingPathComponent("quoted.dat")
        let gb = CFStringConvertEncodingToNSStringEncoding(CFStringEncoding(CFStringEncodings.GB_18030_2000.rawValue))
        let table = """
        # export
        样品编号;f;note
        "A;1";1;"x""y"
        B;2;two
        "A;1";3;three
        """
        guard let encoded = table.data(using: .init(rawValue: gb)) else { throw StoreSelectedInputs.issue("GB18030 fixture unavailable") }
        try encoded.write(to: quoted)
        let initial = try await BatteryEISReview.capture(quoted, root: scratch)
        defer { initial.copy.release() }
        try check(initial.review.samples.map(\.id) == ["A;1","B"], "Quoted/GB18030 sample IDs diverged")
        let picked = try await BatteryEISReview.capture(quoted, root: scratch, reviewed: initial.review, selection: "A;1")
        defer { picked.copy.release() }
        let subset = try String(contentsOf: picked.input, encoding: .utf8)
        try check(subset.contains(#""A;1";1;"x""y""#) && !subset.contains("B;2;two"), "Quoted rows diverged")
        let unlabelled = out.appendingPathComponent("unlabelled.txt")
        try Data("f x y\n1 2 3\n2 1 3\n3 2 1\n".utf8).write(to: unlabelled)
        let plain = try await BatteryEISReview.capture(unlabelled, root: scratch)
        defer { plain.copy.release() }
        try check(plain.review.column == nil && !plain.review.requiresChoice, "Inferred a sample without an ID column")

        let recordsAfter = try await records()
        try check(recordsAfter.filter { $0.string("kind") == "experiment" }.count == 3, "Unexpected number of saved analyses")
        print("Three cells: 44/44/44; unselected, unknown, ambiguous and stale inputs rejected; ID01 → ID02 switched on the same file; three analyses reopened.")
    }

    @MainActor static func main() async {
        do { try await verify() } catch {
            FileHandle.standardError.write(Data(("Battery EIS QA: " + error.localizedDescription + "\n").utf8))
            exit(1)
        }
    }
}
