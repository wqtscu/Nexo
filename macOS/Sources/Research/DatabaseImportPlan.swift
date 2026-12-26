import Foundation

// A review-only queue. Nothing touches the archive until the user commits.
struct DatabaseImportPlan {
    static func matchNotice(_ status: String) -> String? {
        switch status {
        case "ambiguous": return L("多条记录使用同一编号，待确认")
        case "conflicting_observation": return L("现场记录中的编号不一致")
        default: return nil
        }
    }

    enum Status: String {
        case queued, importing, imported, reused, failed, uncertain
        var isComplete: Bool { self == .imported || self == .reused }
        var title: String {
            switch self {
            case .queued: return L("待导入")
            case .importing: return L("导入中")
            case .imported: return L("已导入")
            case .reused: return L("已复用")
            case .failed: return L("未完成")
            case .uncertain: return L("待确认")
            }
        }
    }
    struct Item: Identifiable {
        let url: URL
        var id: String { url.standardizedFileURL.path }
        // nil follows the batch default; [] explicitly defers association.
        var recordIDs: Set<String>?
        var automaticMatch = false
        var matchStatus = ""
        var folder:[String:String]?
        var folderDisplayName:String?
        var displayPath:String {
            if let name=folder?["name"],let path=folder?["relative"] { return (folderDisplayName ?? name)+"/"+path }
            return url.lastPathComponent
        }
        var workbook = Workbook()
        var delimited: Bool { ["csv","tsv"].contains(url.pathExtension.lowercased()) }
        var headerMode = ""
        var headerReview: [String:Any] = [:]
        var reviewError = ""
        var status: Status = .queued
        var error = ""
        var datasetID = ""
        var completedRecordIDs = Set<String>()
    }
    struct Workbook {
        var sheet = ""
        var range = ""
        var columnLetters = false

        var options: [String: Any] {
            guard !sheet.isEmpty else { return [:] }
            var values: [String: Any] = ["sheet": sheet]
            let trimmedRange = range.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
            if !trimmedRange.isEmpty { values["cell_range"] = trimmedRange }
            if columnLetters { values["header_mode"] = "column_letters" }
            return values
        }
    }
    var projectID: String
    var defaultRecordIDs = Set<String>()
    var automaticByDefault = true
    var items: [Item] = []
    var hasAttempted = false

    init(projectID: String, urls: [URL], folders:[String:[String:String]] = [:], folderDisplayNames:[String:String] = [:]) {
        self.projectID = projectID
        append(urls)
        for i in items.indices {
            let folder=folders[items[i].id]
            items[i].folder=folder
            items[i].folderDisplayName=folder?["key"].flatMap {folderDisplayNames[$0]}
        }
    }
    // Only the review UI uses these labels. Identical trailing folder names
    // grow by one parent at a time, as far as necessary for each source.
    static func sourceLabel(for url:URL, among urls:[URL], avoiding reserved:Set<String> = []) -> String {
        let current=url.standardizedFileURL
        let parts=current.pathComponents.filter{$0 != "/"}
        guard !parts.isEmpty else{return current.lastPathComponent}
        let peers=urls.map(\.standardizedFileURL).filter{$0.path != current.path && $0.lastPathComponent == current.lastPathComponent}
        for length in 1...parts.count {
            let suffix=parts.suffix(length)
            let name=suffix.joined(separator:"/")
            if !reserved.contains(name) && (length==parts.count || !peers.contains(where:{$0.pathComponents.suffix(length).elementsEqual(suffix)})) {return name}
        }
        return current.path
    }
    func displayName(for item:Item) -> String {
        if item.folder != nil {return item.displayPath}
        let reserved=Set(items.filter{$0.folder != nil}.map(\.displayPath))
        return Self.sourceLabel(for:item.url,among:items.filter{$0.folder==nil}.map(\.url),avoiding:reserved)
    }
    var pending: [Item] { items.filter { !$0.status.isComplete } }
    var completed: [Item] { items.filter { $0.status.isComplete } }
    var failedCount: Int { items.filter { $0.status == .failed }.count }
    var uncertainCount: Int { items.filter { $0.status == .uncertain }.count }
    var summary: String {
        let added = items.filter { $0.status == .imported }.count
        let reused = items.filter { $0.status == .reused }.count
        return String(format:L("新增 %ld · 复用 %ld · 未完成 %ld"),added,reused,failedCount) + (uncertainCount > 0 ? " · "+String(format:L("待确认 %ld"),uncertainCount) : "")
    }
    func records(for item: Item) -> Set<String> {
        item.status.isComplete ? item.completedRecordIDs : (item.recordIDs ?? defaultRecordIDs)
    }
    func usesAutomaticMatch(_ item: Item) -> Bool {
        !item.status.isComplete && item.recordIDs == nil && defaultRecordIDs.isEmpty && automaticByDefault
    }
    mutating func append(_ urls: [URL]) {
        var known = Set(items.map(\.id))
        for url in urls where url.isFileURL {
            if known.insert(url.standardizedFileURL.path).inserted { items.append(Item(url: url)) }
        }
    }
    mutating func changeProject(_ id: String) {
        guard id != projectID, !hasAttempted else { return }
        projectID = id
        defaultRecordIDs = []
        automaticByDefault = true
        for index in items.indices { items[index].recordIDs = nil }
    }
    mutating func applyDefaultToPending() {
        for index in items.indices where !items[index].status.isComplete { items[index].recordIDs = nil }
    }
    mutating func remove(_ id: String) {
        items.removeAll { $0.id == id && !$0.status.isComplete && $0.status != .importing }
    }
    mutating func setRecords(_ ids: Set<String>?, for id: String) {
        guard let index = items.firstIndex(where: { $0.id == id }), !items[index].status.isComplete, items[index].status != .importing else { return }
        items[index].recordIDs = ids
    }
    mutating func setWorkbook(_ workbook: Workbook, for id: String) {
        guard let index = items.firstIndex(where: { $0.id == id }),
              !items[index].status.isComplete, items[index].status != .importing else { return }
        items[index].workbook = workbook
    }
    // The request captures the exact reviewed assignments. Completed files are
    // never resubmitted, even when another file fails or the user retries.
    mutating func begin() -> [Item] {
        guard !projectID.isEmpty, !items.contains(where: { $0.status == .importing }) else { return [] }
        let submitted = pending.map { item -> Item in
            var value = item
            value.automaticMatch = usesAutomaticMatch(item)
            value.recordIDs = records(for: item)
            return value
        }
        guard !submitted.isEmpty else { return [] }
        hasAttempted = true
        let ids = Set(submitted.map(\.id))
        for index in items.indices where ids.contains(items[index].id) {
            items[index].status = .importing
            items[index].error = ""
        }
        return submitted
    }
    func arguments(for submitted: [Item]) -> [String: Any] {
        ["project_id": projectID, "files": submitted.map {
            var file: [String: Any] = ["path": $0.url.path, "record_ids": Array($0.recordIDs ?? []).sorted()]
            if $0.automaticMatch { file["link_mode"] = "automatic" }
            if let folder=$0.folder {file["folder"]=folder}
            if $0.delimited, !$0.headerMode.isEmpty {
                file["options"] = ["header_mode":$0.headerMode,"reviewed_sha256":$0.headerReview["sha256"] as? String ?? ""]
            }
            if !$0.workbook.options.isEmpty { file["options"] = $0.workbook.options }
            return file
        }]
    }
    mutating func finish(_ response: [String: Any], submitted: [Item]) {
        let results = response["results"] as? [[String: Any]] ?? []
        for (position, item) in submitted.enumerated() {
            guard let index = items.firstIndex(where: { $0.id == item.id }) else { continue }
            let matching = results.filter {
                ($0["index"] as? Int) == position && ($0["path"] as? String) == item.url.path
                && ($0["project_id"] as? String) == projectID
            }
            guard matching.count == 1, let result = matching.first else {
                items[index].status = .uncertain
                items[index].error = "未收到此文件的完整结果。可重试确认，已归档的相同文件会复用。"
                continue
            }
            let status = result["status"] as? String ?? ""
            let datasetID = result["dataset_id"] as? String ?? ""
            let returnedLinks = result["linked_record_ids"] as? [String]
            let linkedIDs = Set(returnedLinks ?? [])
            let match = result["fieldMatch"] as? [String: Any]
            let autoID = match?["status"] as? String == "linked" ? match?["recordId"] as? String : nil
            let expectedIDs = item.automaticMatch ? Set([autoID].compactMap { $0 }) : (item.recordIDs ?? [])
            if ["imported", "reused"].contains(status), !datasetID.isEmpty, returnedLinks != nil, expectedIDs == linkedIDs {
                items[index].status = status == "imported" ? .imported : .reused
                items[index].datasetID = datasetID
                items[index].completedRecordIDs = linkedIDs
                items[index].matchStatus = match?["status"] as? String ?? ""
                items[index].error = ""
            } else if status == "error" {
                items[index].status = .failed
                items[index].error = result["error"] as? String ?? "导入未完成，请检查文件后重试。"
            } else {
                items[index].status = .uncertain
                items[index].error = "返回结果不完整。可重试确认，已归档的相同文件会复用。"
            }
        }
    }
    mutating func interrupted(_ message: String, submitted: [Item]) {
        let ids = Set(submitted.map(\.id))
        for index in items.indices where ids.contains(items[index].id) && !items[index].status.isComplete {
            items[index].status = .uncertain
            items[index].error = String(format:L("结果待确认：%@。重试会复用已归档的文件。"),message)
        }
    }
}

enum DatabaseImportPresentation {
    static func recordTitle(_ record: [String: Any]) -> String {
        let payload = record["payload"] as? [String: Any] ?? [:]
        return payload["name"] as? String ?? record["title"] as? String ?? "实验记录"
    }
    static func matches(_ record: [String: Any], query: String) -> Bool {
        let words = query.split(whereSeparator: \.isWhitespace).map(String.init)
        let payload = record["payload"] as? [String: Any] ?? [:]
        let structured = payload["structuredExperiment"] as? [String: Any] ?? [:]
        let text = [recordTitle(record), payload["experimentDate"] as? String ?? "", structured["sampleId"] as? String ?? ""].joined(separator: " ")
        return words.allSatisfy { text.localizedCaseInsensitiveContains($0) }
    }
    static func associationSummary(_ ids: Set<String>, records: [[String: Any]], automatic: Bool = false) -> String {
        guard !ids.isEmpty else { return L(automatic ? "按样品编号匹配" : "暂不关联实验记录") }
        let titles = records.filter { ids.contains($0["id"] as? String ?? "") }.map(recordTitle)
        if titles.isEmpty { return String(format:L("实验记录 %ld"),ids.count) }
        let preview=titles.count>1 ? String(format:L("%@、%@"),titles[0],titles[1]) : titles[0]
        return ids.count>2 ? String(format:L("%@ 等 %ld 条记录"),preview,ids.count) : preview
    }
}
