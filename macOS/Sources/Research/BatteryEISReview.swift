import Foundation
import CryptoKit
import Darwin

/// Sample identity comes only from an explicit ID column in the instrument table.
struct BatteryEISReview {
    struct Sample: Identifiable {
        let id: String
        let rows: Int
    }

    let digest: String
    let column: String?
    let samples: [Sample]

    var requiresChoice: Bool { samples.count > 1 }
    var rowCount: Int { samples.reduce(0) { $0 + $1.rows } }

    func sample(for selection: String) -> Sample? {
        if selection.isEmpty { return samples.count == 1 ? samples[0] : nil }
        return samples.first { $0.id.utf8.elementsEqual(selection.utf8) }
    }

    func scope(_ selection: String) -> String {
        guard let column else { return "文件未提供样品编号列" }
        guard let sample = sample(for: selection) else { return "\(samples.count) 个样品，共 \(rowCount) 行。请按 \(column) 选择一个样品后运行。" }
        return "样品 \(sample.id) · \(sample.rows) / \(rowCount) 行"
    }

    struct Snapshot {
        let copy: StoreSelectedInputs.Copy
        let input: URL
        let review: BatteryEISReview
    }

    // Read the picker-granted file once. Inspect and stage these same bytes so a
    // replacement during the preview/run interval cannot change the analysis.
    private static func sourceBytes(_ url: URL) throws -> Data {
        guard url.isFileURL else { throw StoreSelectedInputs.issue("请选择本机数据文件。") }
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        let fd = open(url.path, O_RDONLY | O_NONBLOCK | O_NOFOLLOW | O_CLOEXEC)
        return try StoreProjectFiles.readOpenFile(fd, maxBytes: 32 * 1024 * 1024) { input, before in
            var data = Data()
            while let chunk = try input.read(upToCount: 1024 * 1024), !chunk.isEmpty {
                guard data.count + chunk.count <= before.st_size else { throw StoreSelectedInputs.issue("源文件已变化，请重新预览。") }
                data.append(chunk)
            }
            var after = stat()
            guard fstat(fd, &after) == 0, data.count == before.st_size, before.st_size == after.st_size,
                  before.st_ctimespec.tv_sec == after.st_ctimespec.tv_sec, before.st_ctimespec.tv_nsec == after.st_ctimespec.tv_nsec else {
                throw StoreSelectedInputs.issue("源文件已变化，请重新预览。")
            }
            return data
        }
    }

    static func capture(_ url: URL, root: URL, reviewed: BatteryEISReview? = nil, selection: String = "") async throws -> Snapshot {
        try await Task.detached(priority: .userInitiated) {
            let data = try sourceBytes(url)
            let digest = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
            if let reviewed {
                guard digest == reviewed.digest else { throw StoreSelectedInputs.issue("源文件已变化，请重新选择文件并核对样品。") }
                if reviewed.requiresChoice && selection.isEmpty { throw StoreSelectedInputs.issue("表格中有多个样品，请先选择一个样品编号。") }
                if !selection.isEmpty && reviewed.sample(for: selection) == nil { throw StoreSelectedInputs.issue("找不到所选样品，请重新选择。") }
            }
            let subsetColumn = reviewed?.requiresChoice == true ? reviewed?.column : nil
            let table = try BatteryEISTable(data: data, selecting: selection, column: subsetColumn)
            let review = BatteryEISReview(digest: digest, column: table.column, samples: table.samples)
            var bytes = data, name = url.lastPathComponent
            if let column = subsetColumn {
                guard let sample = review.sample(for: selection) else { throw StoreSelectedInputs.issue("找不到所选样品。") }
                let source: [String: Any] = ["source":name, "sha256":digest, "column":column,
                                              "id":sample.id, "selectedRows":sample.rows, "sourceRows":review.rowCount]
                let provenance = try JSONSerialization.data(withJSONObject: source, options: [.sortedKeys])
                bytes = Data("# Nexo ".utf8)
                bytes.append(provenance)
                bytes.append(0x0a)
                bytes.append(contentsOf: table.selectedText.utf8)
                let label = selection.unicodeScalars.prefix(24).map { CharacterSet.alphanumerics.contains($0) ? String($0) : "-" }.joined()
                let suffix = SHA256.hash(data: Data(selection.utf8)).prefix(4).map { String(format: "%02x", $0) }.joined()
                let stem = String(url.deletingPathExtension().lastPathComponent.unicodeScalars.prefix(32))
                name = "\(stem)-selected-\(label)-\(suffix).\(url.pathExtension)"
            }
            let folder = root.appendingPathComponent("cache/selected-inputs").appendingPathComponent(UUID().uuidString, isDirectory: true)
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions:0o700])
            let input = folder.appendingPathComponent(name), copy = StoreSelectedInputs.Copy(url: input, directory: folder)
            do {
                try bytes.write(to: input, options: .withoutOverwriting)
                return Snapshot(copy: copy, input: input, review: review)
            } catch {
                copy.release()
                throw error
            }
        }.value
    }
}

// Follow the battery reader's delimiter/encoding/comment conventions. Keep all
// columns and their original text in acquisition order, including quoted fields.
private struct BatteryEISTable {
    var column: String?
    var samples: [BatteryEISReview.Sample] = []
    var selectedText = ""

    init(data: Data, selecting selection: String, column selectedColumn: String?) throws {
        let gb = CFStringConvertEncodingToNSStringEncoding(CFStringEncoding(CFStringEncodings.GB_18030_2000.rawValue))
        guard var text = String(data: data, encoding: .utf8) ?? String(data: data, encoding: .init(rawValue: gb)) else {
            throw StoreSelectedInputs.issue("无法读取文本编码，请导出 UTF-8 CSV/TSV。")
        }
        if text.first == "\u{feff}" { text.removeFirst() }
        var rest = text[...]
        func nextLine() -> String? {
            while !rest.isEmpty {
                let end = rest.firstIndex(where: \.isNewline) ?? rest.endIndex
                let line = rest[..<end].trimmingCharacters(in: .whitespaces)
                rest = end == rest.endIndex ? ""[...] : rest[rest.index(after: end)...]
                if !line.isEmpty && !line.hasPrefix("#") { return line }
            }
            return nil
        }
        guard let headerLine = nextLine() else { throw StoreSelectedInputs.issue("文件没有表格数据。") }
        let delimiter = [",", "\t", ";"].first { headerLine.contains($0) }?.first
        var reader = BatteryEISRow(delimiter: delimiter)
        guard let header = try reader.read(headerLine) else { throw StoreSelectedInputs.issue("表头引号未闭合。") }
        let keys = header.map { $0.trimmingCharacters(in: .whitespaces).lowercased() }
        let aliases = ["cell_id", "sample_id", "电芯编号", "样品编号", "电池编号"]
        var indices: [Int] = []
        for alias in aliases {
            let matches = keys.indices.filter { keys[$0] == alias }
            guard matches.count <= 1 else { throw StoreSelectedInputs.issue("样品编号列重复，请核对表头。") }
            indices.append(contentsOf: matches)
        }
        guard !indices.isEmpty else { return }
        var counts = indices.map { _ in [String:Int]() }
        var order = indices.map { _ in [String]() }
        let selectedIndex = selectedColumn.flatMap { header.firstIndex(of: $0) }
        var selectedIDs: [String]?
        var total = 0
        var original = ""
        if selectedIndex != nil { selectedText = headerLine + "\n" }
        while let line = nextLine() {
            if selectedIndex != nil { original += line + "\n" }
            guard let fields = try reader.read(line) else { continue }
            total += 1
            guard total <= 250_000, fields.count == header.count else { throw StoreSelectedInputs.issue("数据行过多或列数不一致，请核对导出表。") }
            let ids = indices.map { fields[$0] }
            for (i, id) in ids.enumerated() {
                guard !id.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, id.unicodeScalars.count <= 150,
                      !id.unicodeScalars.contains(where: { CharacterSet.controlCharacters.contains($0) }) else {
                    throw StoreSelectedInputs.issue("样品编号缺失、过长或含控制字符。")
                }
                // Swift strings compare canonically. Distinct instrument labels must never merge.
                if let entry = counts[i].index(forKey: id) {
                    guard counts[i][entry].key.utf8.elementsEqual(id.utf8) else { throw StoreSelectedInputs.issue("样品编号编码不一致，请先核对。") }
                } else {
                    guard counts[i].count < 500 else { throw StoreSelectedInputs.issue("样品超过 500 个，请先按批次分表。") }
                    order[i].append(id)
                }
                counts[i][id, default: 0] += 1
            }
            if let selectedIndex, fields[selectedIndex].utf8.elementsEqual(selection.utf8) {
                guard selectedIDs == nil || selectedIDs == ids else { throw StoreSelectedInputs.issue("所选编号仍包含多个样品或电芯，请先按两个编号分表。") }
                selectedIDs = ids
                selectedText += original
            }
            original = ""
        }
        guard !reader.inQuotes else { throw StoreSelectedInputs.issue("数据行引号未闭合。") }
        let group = counts.firstIndex { $0.count > 1 } ?? 0
        column = header[indices[group]]
        samples = order[group].map { .init(id: $0, rows: counts[group][$0]!) }
    }
}

private struct BatteryEISRow {
    let delimiter: Character?
    var inQuotes = false
    private var afterQuote = false
    private var value = ""
    private var fields: [String] = []

    init(delimiter: Character?) { self.delimiter = delimiter }

    mutating func read(_ line: String) throws -> [String]? {
        guard let delimiter else { return line.split(whereSeparator: \.isWhitespace).map(String.init) }
        for c in line {
            if inQuotes {
                if c == "\"" { inQuotes = false; afterQuote = true } else { value.append(c) }
            } else if c == delimiter {
                fields.append(value); value = ""; afterQuote = false
            } else if c == "\"" && (afterQuote || value.isEmpty) {
                if afterQuote { value.append(c) }
                inQuotes = true; afterQuote = false
            } else if afterQuote {
                throw StoreSelectedInputs.issue("数据行引号或分隔符无效。")
            } else { value.append(c) }
        }
        if inQuotes { value.append("\n"); return nil }
        fields.append(value)
        let row = fields
        fields = []; value = ""; afterQuote = false
        return row
    }
}
