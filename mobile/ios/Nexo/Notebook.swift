import Foundation
import Combine

enum CaptureSource {
    case manual
    case device(name: String, capturedAt: Date, authorized: Bool)
}

@MainActor
final class Notebook: ObservableObject {
    @Published private(set) var entries: [FieldRecord] = []
    @Published private(set) var unavailable = false

    private struct Archive: Codable {
        let version: Int
        let entries: [FieldRecord]
    }

    enum Issue: LocalizedError {
        case invalid, unavailable, conflict, missingTitle, device
        var errorDescription: String? {
            switch self {
            case .invalid: "无法读取本机记录，原文件已保留。"
            case .unavailable: "未保存。请解锁设备并检查本机剩余空间后重试。"
            case .conflict: "这条记录已更新。请返回并重新打开。"
            case .missingTitle: "请填写标题。"
            case .device: "请核实设备来源、采集权限和文字内容。"
            }
        }
    }

    private let folder: URL
    private var file: URL { folder.appending(path: "records.json") }

    init(folder: URL = URL.applicationSupportDirectory.appending(path: "FieldNotes", directoryHint: .isDirectory)) {
        self.folder = folder
        reload()
    }

    private func excludeFromBackup(_ url: URL) throws {
        var target = url
        var protection = URLResourceValues()
        protection.isExcludedFromBackup = true
        try target.setResourceValues(protection)
    }

    func reload() {
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true,
                attributes: [.protectionKey: FileProtectionType.complete])
            try excludeFromBackup(folder)
            let data: Data
            do {
                data = try Data(contentsOf: file)
            } catch CocoaError.fileReadNoSuchFile {
                entries = []
                unavailable = false
                return
            }
            let archive = try JSONDecoder().decode(Archive.self, from: data)
            guard archive.version == 1,
                  Set(archive.entries.map(\.id)).count == archive.entries.count,
                  archive.entries.allSatisfy(\.hasTitle) else { throw Issue.invalid }
            entries = archive.entries.sorted { $0.updatedAt > $1.updatedAt }
            unavailable = false
        } catch {
            // An unreadable archive is not an empty notebook. Never overwrite it.
            unavailable = true
        }
    }

    func desktopReply(_ text: String) throws -> RecordDraft {
        let draft = try draftForPaste(text)
        guard draft.suggestion != nil else { throw DesktopSuggestion.Issue.malformed }
        return draft
    }

    func draftForPaste(_ text: String, source: CaptureSource = .manual) throws -> RecordDraft {
        guard !unavailable else { throw Issue.invalid }
        switch source {
        case .manual:
            return try DesktopSuggestion.draft(for: text, entries: entries)
        case let .device(name, capturedAt, authorized):
            // Adapters hand an unsaved observation to the same review flow as a manual import.
            guard authorized, name.rangeOfCharacter(from: .controlCharacters.union(.newlines)) == nil,
                  let source = try? DesktopSuggestion.validatedBody(name),
                  (try? DesktopSuggestion.validatedBody(text)) != nil else { throw Issue.device }
            var draft = RecordDraft(pastedText: text)
            draft.entry.observation = "来源设备：\(source)\n采集时间：\(capturedAt.ISO8601Format())\n" + text
            return draft
        }
    }

    func save(_ draft: RecordDraft, now: Date = .now) throws {
        guard !unavailable else { throw Issue.invalid }
        let current = entries.first { $0.id == draft.id }
        guard draft.original == current else { throw Issue.conflict }
        var updated = try draft.entryForSave()
        guard updated.hasTitle else { throw Issue.missingTitle }
        // The handoff exposes whole UTC seconds. Never reuse an exported version.
        if let current {
            let nextSecond = current.updatedAt.timeIntervalSince1970.rounded(.down) + 1
            updated.updatedAt = max(now, Date(timeIntervalSince1970: nextSecond))
        } else {
            updated.updatedAt = now
        }
        var proposal = entries.filter { $0.id != updated.id }
        proposal.insert(updated, at: 0)
        do {
            // Stage inside an excluded directory. The rename keeps data protection
            // and backup exclusion in place even when replacing an older version.
            let stage = folder.appending(path: UUID().uuidString)
            defer { try? FileManager.default.removeItem(at: stage) }
            let data = try JSONEncoder().encode(Archive(version: 1, entries: proposal))
            try data.write(to: stage, options: [.withoutOverwriting, .completeFileProtection])
            try excludeFromBackup(stage)
            guard rename(stage.path, file.path) == 0 else { throw Issue.unavailable }
        } catch {
            throw Issue.unavailable
        }
        entries = proposal
    }

    func toggleReview(_ entry: FieldRecord) throws {
        var draft = RecordDraft(existing: entry)
        draft.entry.reviewed.toggle()
        try save(draft)
    }
}
