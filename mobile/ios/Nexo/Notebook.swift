import Foundation
import Combine

@MainActor
final class Notebook: ObservableObject {
    @Published private(set) var entries: [FieldRecord] = []
    @Published private(set) var unavailable = false

    private struct Archive: Codable {
        let version: Int
        let entries: [FieldRecord]
    }

    enum Issue: LocalizedError {
        case invalid, unavailable, conflict, missingTitle
        var errorDescription: String? {
            switch self {
            case .invalid: "无法读取本机记录，原文件已保留。"
            case .unavailable: "未保存。请解锁设备并检查本机剩余空间后重试。"
            case .conflict: "这条记录已更新。请返回并重新打开。"
            case .missingTitle: "请填写标题。"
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

    func draftForPaste(_ text: String) throws -> RecordDraft {
        guard !unavailable else { throw Issue.invalid }
        return try DesktopSuggestion.draft(for: text, entries: entries)
    }

    func save(_ draft: RecordDraft, now: Date = .now) throws {
        guard !unavailable else { throw Issue.invalid }
        let current = entries.first { $0.id == draft.id }
        guard draft.original == current else { throw Issue.conflict }
        // A no-op editor save must keep the version used by pending desktop replies.
        if current != nil && draft.suggestion == nil && !draft.changed { return }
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
