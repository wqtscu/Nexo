import Foundation

struct FieldRecord: Codable, Identifiable, Equatable {
    let id: UUID
    var title: String
    var project: String
    var observation: String
    var reason: String
    var next: String
    var reviewed: Bool
    let createdAt: Date
    var updatedAt: Date

    init(pastedText: String = "", now: Date = .now) {
        id = UUID()
        let input = pastedText.trimmingCharacters(in: .whitespacesAndNewlines)
        title = String(input.prefix(48).prefix { !$0.isNewline })
        project = ""
        observation = pastedText
        reason = ""
        next = ""
        reviewed = false
        createdAt = now
        updatedAt = now
    }

    var status: String { reviewed ? "已复核" : "待跟进" }
    var hasTitle: Bool { !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    static let desktopTextLimit = 6_000

    // Compare exactly what the editor would save. Whitespace in the body is evidence.
    fileprivate var editorValue: FieldRecord {
        var result = self
        result.title = title.trimmingCharacters(in: .whitespacesAndNewlines)
        result.project = projectKey
        return result
    }

    // This limit applies to a single record's original fields, before export formatting.
    // Existing archives remain readable even when an older entry exceeds the limit.
    private struct TextTooLarge: LocalizedError {
        let excess: Int
        var errorDescription: String? {
            "这条记录的文字合计超过 256 KiB（UTF-8）。内容已保留，请至少减少 \(excess) 字节后再试。"
        }
    }

    func validateTextSize() throws {
        let limit = 256 * 1024
        let bytes = [title, project, observation, reason, next].reduce(0) { $0 + $1.utf8.count }
        guard bytes <= limit else { throw TextTooLarge(excess: bytes - limit) }
    }

    func matches(_ query: String) -> Bool {
        let term = query.trimmingCharacters(in: .whitespacesAndNewlines)
        return term.isEmpty || [title, project, observation, reason, next, status, id.uuidString]
            .contains { $0.localizedStandardContains(term) }
    }

    // Show the matching passage even when it is deep inside a long rationale.
    // Slicing here only affects the list, never the editor or handoff.
    func preview(pendingOnly: Bool, query: String) -> String {
        let fields = pendingOnly ? [next, observation, reason] : [observation, reason, next]
        let term = query.trimmingCharacters(in: .whitespacesAndNewlines)
        if !term.isEmpty {
            for text in fields {
                guard let hit = text.localizedStandardRange(of: term) else { continue }
                let start = text.index(hit.lowerBound, offsetBy: -12, limitedBy: text.startIndex) ?? text.startIndex
                let context = text[start...].prefix(160).split(whereSeparator: \.isNewline).joined(separator: " ")
                return (start == text.startIndex ? "" : "…") + context
            }
        }
        for text in fields {
            let value = text.trimmingCharacters(in: .whitespacesAndNewlines)
            if !value.isEmpty && value != title { return String(value.prefix(160)) }
        }
        return ""
    }

    // Keep the complete multiline fields in storage. Only the explicit export is flattened.
    var plainText: String {
        func oneLine(_ value: String) -> String {
            value.split(whereSeparator: \.isNewline).joined(separator: " ")
                .trimmingCharacters(in: .whitespacesAndNewlines)
        }
        return [
            "Nexo · 现场记录",
            "编号：\(id.uuidString.lowercased())",
            "更新时间：\(updatedAt.ISO8601Format())",
            "标题：\(oneLine(title))",
            "项目或批次：\(oneLine(project))",
            "观察：\(oneLine(observation))",
            "判断依据：\(oneLine(reason))",
            "下一步：\(oneLine(next))",
            "状态：\(status)"
        ].joined(separator: "\n")
    }
}

struct RecordDraft: Identifiable {
    let original: FieldRecord?
    var entry: FieldRecord
    var suggestion: String?
    var template: CaptureTemplate?
    var focusField: RecordField?
    private var inheritedProject = ""
    var id: UUID { entry.id }
    var changed: Bool {
        if let suggestion { return !suggestion.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
        if let original { return entry.editorValue != original.editorValue }
        return entry.projectKey != inheritedProject || entry.hasTitle ||
            [entry.observation, entry.reason, entry.next].contains { !$0.isEmpty }
    }

    init(existing: FieldRecord? = nil, pastedText: String = "", template: CaptureTemplate? = nil,
         focusField: RecordField? = nil) {
        original = existing
        entry = existing ?? FieldRecord(pastedText: pastedText)
        self.template = template
        self.focusField = focusField
    }

    init(continuing project: String) {
        self.init()
        entry.project = project
        inheritedProject = entry.projectKey
    }

    var suggestionProblem: String? {
        guard suggestion != nil else { return nil }
        guard changed else { return "请输入要追加的建议。" }
        do { _ = try entryForSave() }
        catch { return error.localizedDescription }
        return nil
    }

    // Only the proposed next step is editable when reviewing a desktop reply.
    func entryForSave() throws -> FieldRecord {
        guard let suggestion else {
            try entry.validateTextSize()
            return entry.editorValue
        }
        guard var updated = original else { throw DesktopSuggestion.Issue.unknown }
        let body = try DesktopSuggestion.validatedBody(suggestion)
        try updated.checkDuplicate(body)
        updated.next += (updated.next.isEmpty ? "" : "\n") + body
        try updated.validateTextSize()
        return updated
    }
}
