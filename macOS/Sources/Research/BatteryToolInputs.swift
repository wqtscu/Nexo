import SwiftUI

/// The reviewed inputs and selections used by the battery panel's Run action.
struct BatteryToolInputs {
    let snapshotRoot: URL
    let tool: String
    let files: [URL]
    let preview: [String:Any]
    let reviews: [URL:BatteryEISReview]

    var columns: [String] { preview["columns"] as? [String] ?? [] }
    var firstReview: BatteryEISReview? { files.first.flatMap { reviews[$0] } }

    func permits(_ selection: String) -> Bool {
        reviews.values.allSatisfy { selection.isEmpty ? !$0.requiresChoice : $0.sample(for: selection) != nil }
    }

    @MainActor static func inspect(_ files: [URL], tool: String, snapshotRoot: URL, notebook: NotebookModel) async throws -> Self {
        guard let first = files.first, files.count <= 12 else { throw StoreSelectedInputs.issue("每批请选择 1–12 个文件。") }
        var reviews: [URL:BatteryEISReview] = [:]
        var preview: [String:Any] = [:]
        if tool == "eis" {
            for file in files {
                let captured = try await BatteryEISReview.capture(file, root: snapshotRoot)
                defer { captured.copy.release() }
                if files.count > 1 && captured.review.requiresChoice {
                    throw StoreSelectedInputs.issue("「\(file.lastPathComponent)」包含多个样品，请单独打开该文件并选择编号。")
                }
                reviews[file] = captured.review
                if file == first {
                    preview = try await notebook.rpc("notebookBatteryPreview", ["tool":tool, "path":captured.input.path])
                    guard captured.review.column == nil || captured.review.rowCount == preview.int("rows") else {
                        throw StoreSelectedInputs.issue("样品行数与表格预览不一致，请核对导出文件。")
                    }
                }
            }
        } else {
            preview = try await notebook.rpc("notebookBatteryPreview", ["tool":tool, "path":first.path])
        }
        return Self(snapshotRoot: snapshotRoot, tool: tool, files: files, preview: preview, reviews: reviews)
    }

    @MainActor func run(_ file: URL, selection: String, options: [String:String], project: String,
                        record: String, revision: Int, notebook: NotebookModel) async throws -> [String:Any] {
        guard files.contains(file) else { throw StoreSelectedInputs.issue("请重新选择文件。") }
        var args: [String:Any] = ["project_id":project, "tool":tool, "options":options, "path":file.path]
        if !record.isEmpty { args["record_id"] = record; args["record_revision"] = revision }
        guard tool == "eis" else { return try await notebook.rpc("notebookBatteryRun", args) }
        guard let review = reviews[file] else { throw StoreSelectedInputs.issue("请先核对样品。") }
        let captured = try await BatteryEISReview.capture(file, root: snapshotRoot, reviewed: review, selection: selection)
        defer { captured.copy.release() }
        args["path"] = captured.input.path
        var result = try await notebook.rpc("notebookBatteryRun", args)
        let scope = review.scope(selection)
        result["sampleDescription"] = options["circuit"] == "仅绘图" ? scope + "。 " + Self.plotDescription(options["imaginary"]) : scope
        return result
    }

    static func plotDescription(_ convention: String?) -> String {
        "仅绘图，未进行等效电路拟合。频率 Hz，阻抗 Ω。源文件虚部为 \(convention ?? "Z″")，Nyquist 纵轴为 −Z″。"
    }
}

struct BatteryEISSamplePicker: View {
    let review: BatteryEISReview
    @Binding var selection: String

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            if review.requiresChoice {
                Picker("样品（\(review.column ?? "")）", selection: $selection) {
                    Text("请选择样品").tag("")
                    ForEach(review.samples) { sample in
                        Text("\(sample.id)（\(sample.rows) 行）").tag(sample.id)
                    }
                }
            }
            Text(verbatim: review.scope(selection)).font(.caption).foregroundStyle(Ink.muted)
        }
    }
}
