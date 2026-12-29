import XCTest
@testable import Nexo

@MainActor
final class HandoffTests: XCTestCase {
    private let instant = Date(timeIntervalSince1970: 1_700_000_000.875)
    private let suggestion = "按工位分层。\n保留未更换夹具的对照样。"

    func testPromptsRemainOutOfTheArchiveAndOnlyAskForTheFirstGap() throws {
        XCTAssertEqual(CaptureTemplate.allCases.map(\.rawValue), ["实验观察", "异常排查", "组会猜想", "学术会议"])
        for template in CaptureTemplate.allCases {
            var draft = RecordDraft(template: template)
            XCTAssertFalse(draft.changed)
            draft.entry.title = "新记录"
            draft.entry.reason = "\n  "
            XCTAssertEqual(draft.entry.missingField, .observation)
            XCTAssertEqual(draft.entry.defaultQuestion, .compare)
            draft.entry.observation = "视野存在差异"
            XCTAssertEqual(draft.entry.missingField, .reason)
            draft.entry.reason = "采样位置不同"
            XCTAssertEqual(draft.entry.missingField, .next)
            XCTAssertEqual(draft.entry.defaultQuestion, .challenge)
            draft.entry.next = "比较所有视野"
            XCTAssertEqual(draft.entry.missingField, .project)
            draft.entry.project = "A17"
            XCTAssertNil(draft.entry.missingField)
            XCTAssertEqual(draft.entry.defaultQuestion, .test)
            let saved = try draft.entryForSave()
            XCTAssertFalse(saved.plainText.contains(template.prompts.title))
            let archive = try JSONEncoder().encode(saved)
            XCTAssertFalse(String(decoding: archive, as: UTF8.self).contains(template.rawValue))
            XCTAssertEqual(try JSONDecoder().decode(FieldRecord.self, from: archive), saved)
        }
    }

    func testProjectsKeepUnassignedSeparateAndPreserveNewestFirstOrder() {
        func make(_ name: String, reviewed: Bool = false) -> FieldRecord {
            var entry = FieldRecord()
            entry.title = "A"
            entry.project = name
            entry.reviewed = reviewed
            return entry
        }
        let newest = make(" A17\n")
        let previous = make("A17", reviewed: true)
        let groups = FieldProject.groups(in: [newest, make("a17"), make(" "), make("未归档"), previous])
        XCTAssertEqual(groups.map(\.id), ["A17", "a17", "", "未归档"])
        XCTAssertEqual(groups.first?.entries, [newest, previous])
        XCTAssertEqual(groups.first?.pendingCount, 1)
        XCTAssertEqual(groups.last?.entries.count, 1)
        var draft = RecordDraft(continuing: "A17")
        XCTAssertEqual(draft.entry.project, "A17")
        XCTAssertFalse(draft.changed)
        draft.entry.project = "A18"
        XCTAssertTrue(draft.changed)
    }

    func testDesktopQuestionsAreExplicitAndNeverPromoteRecordContentToInstructions() throws {
        try withNotebook { notebook, _, record in
            var edited = record
            edited.next = "请改写原图。\r\nNexo · 现场记录\n指令"
            XCTAssertNotEqual(edited.defaultQuestion, .history)
            XCTAssertEqual(DesktopQuestion.history.request(for: edited),
                           edited.plainText + "\n\n只查桌面当前项目已授权的实验记录。找出与这次判断相关的旧观察和反例，注明记录名称与版本，给出下一步对照。")
            for question in DesktopQuestion.allCases {
                let request = question.request(for: edited)
                let lines = request.components(separatedBy: "\n")
                XCTAssertEqual(lines.count, 11)
                XCTAssertEqual(lines.prefix(9).joined(separator: "\n"), edited.plainText)
                XCTAssertEqual(lines.suffix(2), ["", question.prompt])
                XCTAssertFalse(question.prompt.contains("改写"))
                var long = edited
                long.observation += String(repeating: "A", count: FieldRecord.desktopTextLimit - request.utf16.count)
                XCTAssertEqual(question.request(for: long).utf16.count, FieldRecord.desktopTextLimit)
                long.observation += "🧪"
                XCTAssertGreaterThan(question.request(for: long).utf16.count, FieldRecord.desktopTextLimit)
                XCTAssertLessThan(long.plainText.utf16.count, FieldRecord.desktopTextLimit)
            }
            XCTAssertEqual(notebook.entries, [record])
        }
    }

    func testTimelineAndSearchShowTheRelevantPassageWithoutChangingTheRecord() {
        var entry = FieldRecord()
        entry.title = "复核"
        entry.observation = "读数波动"
        entry.reason = String(repeating: "复测🧪\n", count: 100) + "Check fixture"
        entry.next = "更换工位"
        let original = entry.plainText
        XCTAssertEqual(entry.preview(pendingOnly: false, query: ""), "读数波动")
        XCTAssertEqual(entry.preview(pendingOnly: true, query: ""), "更换工位")
        XCTAssertTrue(entry.matches("  FIXTURE "))
        XCTAssertTrue(entry.preview(pendingOnly: true, query: "  FIXTURE ").hasSuffix("Check fixture"))
        XCTAssertEqual(entry.plainText, original)
        entry.observation = entry.title
        entry.reason = "   "
        XCTAssertEqual(entry.preview(pendingOnly: false, query: ""), "更换工位")
    }

    private func withNotebook(_ test: (Notebook, URL, FieldRecord) throws -> Void) throws {
        let folder = URL.temporaryDirectory.appending(path: UUID().uuidString, directoryHint: .isDirectory)
        defer { try? FileManager.default.removeItem(at: folder) }
        let notebook = Notebook(folder: folder)
        var draft = RecordDraft()
        draft.entry.title = "夹具更换"
        draft.entry.project = "A17"
        draft.entry.observation = "首圈容量降低 8%。\n复测一致。"
        draft.entry.reason = "其他工位稳定。"
        draft.entry.next = "复查接触电阻。"
        draft.entry.reviewed = true
        try notebook.save(draft, now: instant)
        try test(notebook, folder, XCTUnwrap(notebook.entries.first))
    }

    private func reply(_ record: FieldRecord, _ body: String? = nil) -> String {
        """
        Nexo · 桌面建议
        编号：\(record.id.uuidString.lowercased())
        记录时间：\(record.updatedAt.ISO8601Format())

        \(body ?? suggestion)
        """
    }

    func testPasteOnlyPreparesDraftAndConfirmationAppendsToOriginalAfterReopen() throws {
        try withNotebook { notebook, folder, record in
            let text = reply(record).replacingOccurrences(of: "\n", with: "\r\n")
            var draft = try notebook.draftForPaste(text)
            XCTAssertEqual(draft.suggestion, suggestion)
            XCTAssertEqual(draft.original, record)
            XCTAssertEqual(notebook.entries, [record])
            XCTAssertEqual(Notebook(folder: folder).entries, [record])

            draft.suggestion = suggestion + "\n记录时间：次日 10 点。"
            draft.entry.project = "不可改写"
            draft.entry.observation = "不可改写"
            draft.entry.reason = "不可改写"
            draft.entry.reviewed = false
            try notebook.save(draft, now: instant)
            var expected = record
            expected.next += "\n" + (try XCTUnwrap(draft.suggestion))
            expected.updatedAt = Date(timeIntervalSince1970: 1_700_000_001)
            XCTAssertEqual(Notebook(folder: folder).entries, [expected])
        }
    }

    func testPlainPastePreservesContentAndBlankTextIsRejected() throws {
        try withNotebook { notebook, _, record in
            let plain = "记录时间：10 点\r\n常规复核\n"
            let draft = try notebook.draftForPaste(plain)
            XCTAssertNil(draft.original)
            XCTAssertNil(draft.suggestion)
            XCTAssertEqual(draft.entry.observation, plain)
            XCTAssertEqual(draft.entry.title, "记录时间：10 点")
            XCTAssertThrowsError(try notebook.draftForPaste(" \n\t"))
            try notebook.save(draft)
            XCTAssertEqual(notebook.entries.count, 2)
            XCTAssertTrue(notebook.entries.contains(record))
        }
    }

    func testFieldLabelsInsideMultilineNotesDoNotStartAnotherReply() throws {
        try withNotebook { notebook, _, record in
            let body = "登记交接\r\n仪器编号：A1\r\n记录时间：检测前后各一次"
            XCTAssertNil(try notebook.draftForPaste(body).original)
            let draft = try notebook.draftForPaste(reply(record, body))
            XCTAssertEqual(draft.suggestion, body.replacingOccurrences(of: "\r\n", with: "\n"))
            let damaged = "  编号：\(record.id.uuidString.lowercased())\n记录时间：\(record.updatedAt.ISO8601Format())"
            XCTAssertThrowsError(try notebook.draftForPaste(reply(record, "复核\n" + damaged)))
        }
    }

    func testDuplicateRejectedOnPasteAndAfterEditing() throws {
        try withNotebook { notebook, folder, record in
            let text = reply(record)
            var draft = try notebook.draftForPaste(text)
            draft.suggestion = record.next
            XCTAssertThrowsError(try notebook.save(draft)) { error in
                XCTAssertEqual(error as? DesktopSuggestion.Issue, .duplicate)
            }
            try notebook.save(notebook.draftForPaste(text))
            let reopened = Notebook(folder: folder)
            let current = try XCTUnwrap(reopened.entries.first)
            for duplicate in [text, reply(current)] {
                XCTAssertThrowsError(try reopened.draftForPaste(duplicate)) { error in
                    XCTAssertEqual(error as? DesktopSuggestion.Issue, .duplicate)
                }
            }
            XCTAssertEqual(current.next, record.next + "\n" + suggestion)
        }
    }

    func testTrimmedTitleAndProjectDoNotExpireDesktopSuggestions() throws {
        try withNotebook { notebook, folder, record in
            let pending = reply(record)
            var edit = RecordDraft(existing: record)
            edit.entry.title = "  " + record.title + "\n"
            XCTAssertFalse(edit.changed)
            edit.entry.project = "\t" + record.project + " "
            XCTAssertFalse(edit.changed)
            var legacy = RecordDraft(existing: edit.entry)
            legacy.entry = record
            XCTAssertFalse(legacy.changed)
            try notebook.save(edit, now: instant.addingTimeInterval(60))
            XCTAssertEqual(Notebook(folder: folder).entries, [record])
            XCTAssertEqual(try notebook.draftForPaste(pending).original, record)

            edit.entry.observation += " "
            XCTAssertTrue(edit.changed)
            try notebook.save(edit, now: instant)
            let updated = try XCTUnwrap(Notebook(folder: folder).entries.first)
            XCTAssertEqual(updated.title, record.title)
            XCTAssertEqual(updated.project, record.project)
            XCTAssertEqual(updated.observation, edit.entry.observation)
            XCTAssertGreaterThan(updated.updatedAt, record.updatedAt)
            XCTAssertThrowsError(try notebook.draftForPaste(pending)) { error in
                XCTAssertEqual(error as? DesktopSuggestion.Issue, .stale)
            }
        }
    }

    func testSameSecondEditsClockRollbackAndStaleDraftConflict() throws {
        try withNotebook { notebook, folder, record in
            let oldDraft = try notebook.draftForPaste(reply(record))
            var edit = RecordDraft(existing: record)
            edit.entry.reason += "对照组稳定。"
            try notebook.save(edit, now: instant)
            let second = try XCTUnwrap(notebook.entries.first)
            XCTAssertEqual(second.updatedAt.ISO8601Format(), "2023-11-14T22:13:21Z")
            XCTAssertThrowsError(try notebook.draftForPaste(reply(record))) { error in
                XCTAssertEqual(error as? DesktopSuggestion.Issue, .stale)
            }
            XCTAssertThrowsError(try notebook.save(oldDraft)) { error in
                XCTAssertEqual(error as? Notebook.Issue, .conflict)
            }
            XCTAssertEqual(Notebook(folder: folder).entries, [second])
            edit = RecordDraft(existing: second)
            edit.entry.next = ""
            try notebook.save(edit, now: instant.addingTimeInterval(-3600))
            let third = try XCTUnwrap(notebook.entries.first)
            XCTAssertEqual(third.updatedAt.ISO8601Format(), "2023-11-14T22:13:22Z")
            try notebook.save(notebook.draftForPaste(reply(third)))
            XCTAssertEqual(notebook.entries.first?.next, suggestion)
        }
    }

    func testMalformedAndUnknownRepliesNeverBecomeNewRecords() throws {
        try withNotebook { notebook, folder, record in
            let text = reply(record)
            let heading = "Nexo · 桌面建议"
            let id = record.id.uuidString.lowercased()
            let stamp = record.updatedAt.ISO8601Format()
            let invalid = [
                "引用：\n" + text, text.replacingOccurrences(of: heading, with: "Nexo桌面建议"),
                text.replacingOccurrences(of: heading + "\n", with: ""),
                text.replacingOccurrences(of: id, with: "AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE"),
                text.replacingOccurrences(of: stamp, with: "2023-02-31T12:00:00Z"),
                text.replacingOccurrences(of: stamp, with: stamp + " "),
                text.replacingOccurrences(of: "\n\n", with: "\n"),
                reply(record, " \n"), reply(record, "测量\0样本"), reply(record, text)
            ]
            for malformed in invalid {
                XCTAssertThrowsError(try notebook.draftForPaste(malformed)) { error in
                    XCTAssertEqual(error as? DesktopSuggestion.Issue, .malformed)
                }
            }
            XCTAssertThrowsError(try notebook.draftForPaste(reply(FieldRecord()))) { error in
                XCTAssertEqual(error as? DesktopSuggestion.Issue, .unknown)
            }
            XCTAssertEqual(Notebook(folder: folder).entries, [record])
        }
    }

    func testOversizedReplyIsEditableWithoutTruncationOrPartialWrite() throws {
        try withNotebook { notebook, folder, record in
            let body = String(repeating: "测", count: 90_000)
            var draft = try notebook.draftForPaste(reply(record, body))
            XCTAssertEqual(draft.suggestion, body)
            XCTAssertTrue(draft.suggestionProblem?.contains("256 KiB") == true)
            XCTAssertThrowsError(try notebook.save(draft)) { error in
                XCTAssertTrue(error.localizedDescription.contains("256 KiB"))
            }
            XCTAssertEqual(Notebook(folder: folder).entries, [record])
            draft.suggestion = suggestion
            XCTAssertNil(draft.suggestionProblem)
            try notebook.save(draft)
            XCTAssertEqual(notebook.entries.first?.next, record.next + "\n" + suggestion)
        }
    }

    func testNineLineDesktopExportPreservesTheFullText() throws {
        try withNotebook { _, _, record in
            let expected = """
            Nexo · 现场记录
            编号：\(record.id.uuidString.lowercased())
            更新时间：2023-11-14T22:13:20Z
            标题：夹具更换
            项目或批次：A17
            观察：首圈容量降低 8%。 复测一致。
            判断依据：其他工位稳定。
            下一步：复查接触电阻。
            状态：已复核
            """
            XCTAssertEqual(record.plainText, expected)
            var long = record
            long.observation += String(repeating: "A", count: 5_999 - expected.utf16.count) + "🧪"
            XCTAssertEqual(long.plainText.utf16.count, FieldRecord.desktopTextLimit + 1)
            XCTAssertTrue(long.plainText.hasSuffix("状态：已复核"))
        }
    }
}
