import Foundation

enum DesktopSuggestion {
    enum Issue: LocalizedError {
        case empty, malformed, unknown, stale, duplicate

        var errorDescription: String? {
            switch self {
            case .empty: "剪贴板中没有可用文字。"
            case .malformed: "桌面建议格式不完整。请在桌面重新复制整条建议，保留编号和记录时间。"
            case .unknown: "本机找不到这个编号。请在原来分享记录的设备上粘贴。"
            case .stale: "这条记录已更新。请重新分享最新记录，再从桌面复制建议。"
            case .duplicate: "这条建议已在「下一步」中，无需重复添加。"
            }
        }
    }

    private static let headings = ["PalmProf · 桌面建议", "Nexo · 桌面建议"]

    // A damaged or quoted reply must not silently become a new observation.
    static func resemblesReply(_ text: String) -> Bool {
        text.range(of: #"(?im)(?:PalmProf|Nexo)\h*(?:·\h*)?桌面建议|^\h*编号\h*[:：][^\r\n]*\r?\n\h*记录时间\h*[:：]"#,
                   options: .regularExpression) != nil
    }

    static func validatedBody(_ text: String) throws -> String {
        let body = text.replacingOccurrences(of: "\r\n", with: "\n")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        guard !body.isEmpty, !body.contains("\0"), !resemblesReply(body),
              body.range(of: #"(?im)^\h*(?:PalmProf|Nexo)\h*·\h*现场记录\h*$"#, options: .regularExpression) == nil
        else { throw Issue.malformed }
        return body
    }

    static func draft(for text: String, entries: [FieldRecord]) throws -> RecordDraft {
        guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { throw Issue.empty }
        guard resemblesReply(text) else {
            guard !text.contains("\0") else { throw Issue.malformed }
            return RecordDraft(pastedText: text)
        }
        let lines = text.replacingOccurrences(of: "\r\n", with: "\n")
            .split(separator: "\n", maxSplits: 4, omittingEmptySubsequences: false)
        guard lines.count == 5, headings.contains(String(lines[0])), lines[3].isEmpty,
              let id = UUID(uuidString: String(lines[1].dropFirst("编号：".count))),
              lines[1] == "编号：\(id.uuidString.lowercased())",
              let date = try? Date(String(lines[2].dropFirst("记录时间：".count)), strategy: .iso8601),
              lines[2] == "记录时间：\(date.ISO8601Format())" else { throw Issue.malformed }
        let body = try validatedBody(String(lines[4]))
        guard let entry = entries.first(where: { $0.id == id }) else { throw Issue.unknown }
        try entry.checkDuplicate(body)
        guard date.ISO8601Format() == entry.updatedAt.ISO8601Format() else { throw Issue.stale }
        var draft = RecordDraft(existing: entry)
        draft.suggestion = body
        return draft
    }
}

extension FieldRecord {
    func checkDuplicate(_ body: String) throws {
        let existing = next.replacingOccurrences(of: "\r\n", with: "\n")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        if "\n\(existing)\n".contains("\n\(body)\n") { throw DesktopSuggestion.Issue.duplicate }
    }
}
