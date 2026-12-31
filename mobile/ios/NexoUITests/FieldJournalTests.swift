import XCTest
import UIKit

@MainActor
final class FieldJournalTests: XCTestCase {
    private let app = XCUIApplication()
    private let title = "Clamp \(Int.random(in: 100000...999999))"
    private let project = "Pilot B7"
    private let observation = "Load changed by 8 N"
    private let reason = "Only after setup"
    private let next = "Verify with control"

    private var row: XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", title)).firstMatch
    }

    // A sheet can leave the navigation bar underneath it in the XCTest tree.
    // The leading button on the visible bar is the native back control.
    private func goBack(file: StaticString = #filePath, line: UInt = #line) {
        let buttons = app.navigationBars.buttons.allElementsBoundByIndex.filter(\.isHittable)
        guard let back = buttons.min(by: { $0.frame.minX < $1.frame.minX }),
              !["home.library", "library.close"].contains(back.identifier) else {
            return XCTFail("No visible back button", file: file, line: line)
        }
        back.tap()
    }

    private func openRecord(file: StaticString = #filePath, line: UInt = #line) {
        let matches = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", title))
        XCTAssertTrue(matches.firstMatch.waitForExistence(timeout: 10), file: file, line: line)
        guard let visible = matches.allElementsBoundByIndex.first(where: \.isHittable) else {
            return XCTFail("No visible record", file: file, line: line)
        }
        visible.tap()
    }

    private func tap(_ control: XCUIElement, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(control.waitForExistence(timeout: 10), "Missing control", file: file, line: line)
        control.tap()
    }

    // Test the rendered content. The system appearance alone does not establish
    // which style a freshly launched window or its presented sheet is using.
    private func brightness(_ image: CGImage) -> Double? {
        let width = 32, height = 64
        var samples = [UInt8](repeating: 0, count: width * height)
        return samples.withUnsafeMutableBytes { bytes in
            guard let context = CGContext(data: bytes.baseAddress, width: width, height: height,
                                          bitsPerComponent: 8, bytesPerRow: width,
                                          space: CGColorSpaceCreateDeviceGray(),
                                          bitmapInfo: CGImageAlphaInfo.none.rawValue) else { return nil }
            context.interpolationQuality = .high
            context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
            return Double(bytes.reduce(0) { $0 + Int($1) }) / Double(bytes.count * 255)
        }
    }

    // The start screen is otherwise monochrome. Catch a missing or blank reader mark.
    private func checkReaderMark(_ image: CGImage) {
        let width = 64, height = 128
        var rgba = [UInt8](repeating: 0, count: width * height * 4)
        let rendered = rgba.withUnsafeMutableBytes { bytes in
            guard let context = CGContext(data: bytes.baseAddress, width: width, height: height,
                                          bitsPerComponent: 8, bytesPerRow: width * 4,
                                          space: CGColorSpaceCreateDeviceRGB(),
                                          bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
            else { return false }
            context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
            return true
        }
        let blue = stride(from: 0, to: rgba.count, by: 4).filter { Int(rgba[$0 + 2]) - Int(rgba[$0]) > 30 }
        XCTAssertTrue(rendered && blue.count > 6, "Reader artwork missing on the start screen")
    }

    private func capture(_ name: String, dark: Bool = false) {
        #if targetEnvironment(simulator)
        // Appearance changes can reach the window after the control tree.
        // Keep the last frame and require the rendered pixels to match.
        let deadline = Date().addingTimeInterval(5)
        var screenshot = app.screenshot()
        while Date() < deadline, let image = screenshot.image.cgImage, let level = brightness(image),
              dark ? level >= 0.4 : level <= 0.6 {
            RunLoop.current.run(until: Date().addingTimeInterval(0.2))
            screenshot = app.screenshot()
        }
        let attachment = XCTAttachment(screenshot: screenshot)
        attachment.name = "NexoJournal-" + name
        attachment.lifetime = .keepAlways
        add(attachment)
        guard let image = screenshot.image.cgImage, let value = brightness(image) else {
            XCTFail("Could not measure \(name)")
            return
        }
        print("Journal brightness \(name) = \(value)")
        if name == "01-start" { checkReaderMark(image) }
        if dark { XCTAssertLessThan(value, 0.4, "Expected dark content in \(name)") }
        else { XCTAssertGreaterThan(value, 0.6, "Expected light content in \(name)") }
        #endif
    }

    private func checkExcerpt(_ text: String) {
        let preview = app.descendants(matching: .any)
            .matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch
        XCTAssertTrue(preview.waitForExistence(timeout: 10), "Missing excerpt \(text)")
    }

    private func enter(_ value: String, in id: String) {
        // SwiftUI reports a vertical TextField as a text view on some iOS releases.
        let match = NSPredicate(format: "identifier == %@ OR label == %@", id, id)
        let single = app.textFields.matching(match).firstMatch
        let field = single.exists ? single : app.textViews.matching(match).firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 5), "Missing input \(id)")
        if !field.isHittable { app.scrollViews.firstMatch.swipeUp() }
        field.tap()
        field.typeText(value)
    }

    private func checkPreview(status: String) throws -> (id: UUID, time: Date) {
        tap(app.buttons["分享预览"])
        let heading = "PalmProf · 现场记录"
        let text = app.descendants(matching: .any)
            .matching(NSPredicate(format: "label BEGINSWITH %@", heading)).firstMatch
        let format = app.buttons["handoff.format"]
        XCTAssertTrue(format.waitForExistence(timeout: 10))
        XCTAssertFalse(text.exists)
        for field in [title, project, status, observation, reason, next] {
            XCTAssertTrue(app.staticTexts[field].exists, "Missing preview field \(field)")
        }
        if app.launchArguments.contains("UICTContentSizeCategoryAccessibilityM") { capture("06-share", dark: true) }
        tap(format)
        XCTAssertTrue(text.waitForExistence(timeout: 10))
        let lines = text.label.components(separatedBy: "\n")
        XCTAssertEqual(lines.count, 9)
        XCTAssertEqual(lines.first, heading)
        let id = try XCTUnwrap(UUID(uuidString: String(lines[1].dropFirst("编号：".count))))
        let time = try Date(String(lines[2].dropFirst("更新时间：".count)), strategy: .iso8601)
        XCTAssertEqual(lines[1], "编号：\(id.uuidString.lowercased())")
        XCTAssertEqual(lines[2], "更新时间：\(time.ISO8601Format())")
        XCTAssertEqual(Array(lines.dropFirst(3)), [
            "标题：\(title)", "项目或批次：\(project)", "观察：\(observation)",
            "判断依据：\(reason)", "下一步：\(next)", "状态：\(status)"
        ])
        // Inspect the handoff actions without writing to the system pasteboard.
        XCTAssertTrue(app.buttons["handoff.copy"].isEnabled)
        XCTAssertTrue(app.buttons["handoff.copy"].isHittable)
        XCTAssertTrue(app.buttons["分享这条记录"].exists)
        tap(format)
        XCTAssertTrue(app.staticTexts[observation].waitForExistence(timeout: 10))
        XCTAssertFalse(text.exists)
        tap(app.buttons["handoff.close"])
        return (id, time)
    }

    private func library(_ title: String) {
        tap(app.buttons["home.library"])
        tap(app.buttons[title])
    }

    private func checkGuideAndCapture() {
        library("field.example")
        checkExcerpt("换了夹具，容量就下降了？")
        tap(app.buttons["完成"])
        tap(app.buttons["composer.options"])
        tap(app.buttons["实验观察"])
        let save = app.buttons["field.save"]
        XCTAssertTrue(save.waitForExistence(timeout: 10))
        XCTAssertFalse(save.isEnabled)
        XCTAssertTrue(app.buttons["field.template"].exists)
        tap(app.buttons["取消"])
        tap(app.buttons["composer.options"])
        tap(app.buttons["导入文字"])
        let prepare = app.buttons["import.prepare"]
        XCTAssertTrue(prepare.waitForExistence(timeout: 10))
        XCTAssertFalse(prepare.isEnabled)
        tap(app.buttons["取消"])
    }

    func testSingleLineCaptureAndFollowUp() {
        continueAfterFailure = false
        let appearance = XCUIDevice.shared.appearance
        defer { XCUIDevice.shared.appearance = appearance }
        XCUIDevice.shared.appearance = .light
        app.launch()
        let send = app.buttons["composer.send"]
        XCTAssertTrue(send.waitForExistence(timeout: 10))
        XCTAssertFalse(send.isEnabled)
        enter(title, in: "记下观察或问题")
        tap(send)
        checkExcerpt("哪些现象让你这样判断")
        tap(app.buttons["question.open"])
        checkExcerpt("使用你的 DeepSeek 额度")
        XCTAssertFalse(app.buttons["question.send"].isEnabled)
        tap(app.buttons["取消"])
        enter(reason, in: "补充判断依据")
        tap(send)
        checkExcerpt("做哪个对照")
        XCTAssertTrue(app.staticTexts[reason].exists)
        app.terminate()
        app.launch()
        openRecord()
        XCTAssertTrue(app.staticTexts[reason].waitForExistence(timeout: 10))
    }

    private func checkResearchQuestion() {
        tap(app.buttons["handoff.ask"])
        checkExcerpt("设计一个能区分它们的对照")
        tap(app.buttons["handoff.format"])
        let text = app.descendants(matching: .any)
            .matching(NSPredicate(format: "label BEGINSWITH %@", "PalmProf · 现场记录")).firstMatch
        XCTAssertTrue(text.waitForExistence(timeout: 10))
        let lines = text.label.components(separatedBy: "\n")
        guard lines.count == 11 else { return XCTFail("Missing question after the nine-line record") }
        XCTAssertEqual(lines[7], "下一步：\(next)")
        XCTAssertEqual(lines[8], "状态：待跟进")
        XCTAssertTrue(lines[9].isEmpty)
        XCTAssertTrue(lines[10].contains("推翻原来的猜想"))
        XCTAssertTrue(app.buttons["handoff.copy"].isEnabled)
        tap(app.buttons["handoff.close"])
    }

    private func checkProject() {
        library("library.projects")
        let group = app.descendants(matching: .any)
            .matching(NSPredicate(format: "label CONTAINS %@", project)).firstMatch
        tap(group)
        checkExcerpt(observation)
        tap(app.buttons["project.create"])
        let field = app.textFields["field.project"]
        XCTAssertTrue(field.waitForExistence(timeout: 10))
        XCTAssertEqual(field.value as? String, project)
        XCTAssertFalse(app.buttons["field.save"].isEnabled)
        tap(app.buttons["取消"])
    }

    func testRecordHandoffAndFollowUpSurviveRelaunch() throws {
        continueAfterFailure = false
        let appearance = XCUIDevice.shared.appearance
        defer { XCUIDevice.shared.appearance = appearance }
        XCUIDevice.shared.appearance = .light
        app.launch()
        XCTAssertTrue(app.buttons["field.create"].waitForExistence(timeout: 10))
        capture("01-start")
        checkGuideAndCapture()
        tap(app.buttons["field.create"])
        let save = app.buttons["field.save"]
        XCTAssertTrue(save.waitForExistence(timeout: 10))
        XCTAssertFalse(save.isEnabled)
        enter(title, in: "editor.title")
        enter(project, in: "field.project")
        enter(observation, in: "editor.observation")
        enter(reason, in: "editor.reason")
        enter(next, in: "editor.next")
        tap(save)
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        checkExcerpt(observation)
        XCTAssertTrue(app.buttons["分享预览"].waitForExistence(timeout: 10))
        capture("03-detail")
        goBack()
        XCTAssertTrue(app.buttons["home.library"].waitForExistence(timeout: 10))
        capture("02-journal")
        openRecord()
        let original = try checkPreview(status: "待跟进")
        checkResearchQuestion()
        goBack()
        checkProject()
        goBack()
        tap(app.buttons["library.close"])

        library("library.pending")
        checkExcerpt(next)
        openRecord()
        XCTAssertTrue(app.buttons["标记已复核"].waitForExistence(timeout: 10))
        capture("04-followup")
        tap(app.buttons["标记已复核"])
        let removed = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: row)
        wait(for: [removed], timeout: 10)

        app.terminate()
        XCUIDevice.shared.appearance = .dark
        app.launch()
        library("library.history")
        openRecord()
        let reviewed = try checkPreview(status: "已复核")
        XCTAssertEqual(reviewed.id, original.id)
        XCTAssertGreaterThan(reviewed.time, original.time)
        tap(app.buttons["移回待跟进"])
        XCTAssertTrue(app.buttons["标记已复核"].waitForExistence(timeout: 10))

        app.terminate()
        let normalArguments = app.launchArguments
        app.launchArguments += ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityM",
                                "-NexoDarkPreview"]
        XCUIDevice.shared.appearance = .dark
        app.launch()
        library("library.pending")
        checkExcerpt(next)
        XCTAssertEqual(XCUIDevice.shared.appearance, .dark)
        capture("05-dark", dark: true)
        openRecord()
        let restored = try checkPreview(status: "待跟进")
        XCTAssertEqual(restored.id, original.id)
        XCTAssertGreaterThan(restored.time, reviewed.time)

        #if targetEnvironment(simulator)
        // Only the disposable CI simulator may receive a synthetic clipboard item.
        if ProcessInfo.processInfo.environment["SIMULATOR_DEVICE_NAME"] == "NexoQA" {
            app.terminate()
            app.launchArguments = normalArguments
            app.launch()
            openRecord()
            tap(app.buttons["标记已复核"])
            XCTAssertTrue(app.buttons["移回待跟进"].waitForExistence(timeout: 10))
            let latest = try checkPreview(status: "已复核")
            XCTAssertEqual(latest.id, original.id)
            try checkReviewedHandoff(id: latest.id, time: latest.time)
        }
        #endif
    }

    #if targetEnvironment(simulator)
    private func checkReviewedHandoff(id: UUID, time: Date) throws {
        goBack()
        let advice = "Repeat with a second fixture"
        let reply = ["PalmProf · 桌面建议", "编号：\(id.uuidString.lowercased())",
                     "记录时间：\(time.ISO8601Format())", "", advice].joined(separator: "\r\n")
        UIPasteboard.general.setItems([["public.utf8-plain-text": reply]],
                                      options: [.localOnly: true, .expirationDate: Date().addingTimeInterval(120)])
        library("library.pending")
        let paste = app.descendants(matching: .any)["followup.paste"]
        XCTAssertTrue(paste.waitForExistence(timeout: 10))
        XCTAssertFalse(row.exists)
        let enabled = XCTNSPredicateExpectation(predicate: NSPredicate(format: "enabled == true"), object: paste)
        wait(for: [enabled], timeout: 10)
        tap(paste)
        let save = app.buttons["field.save"]
        XCTAssertTrue(save.waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts[title].exists)
        XCTAssertTrue(save.isEnabled, "A valid suggestion should be ready to append")
        tap(save)
        let closed = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: save)
        wait(for: [closed], timeout: 10)
        XCTAssertTrue(app.staticTexts[next + "\n" + advice].waitForExistence(timeout: 10),
                      "Pending screen: \(paste.exists), alerts: \(app.alerts.count), detail: \(app.buttons["分享预览"].exists)")
        XCTAssertTrue(app.buttons["移回待跟进"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts[observation].exists)
        XCTAssertTrue(app.staticTexts[reason].exists)
        app.terminate()
        app.launch()
        library("library.history")
        openRecord()
        XCTAssertTrue(app.staticTexts[next + "\n" + advice].waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["移回待跟进"].exists)
        print("Reviewed handoff confirmed and reloaded")
    }
    #endif
}
