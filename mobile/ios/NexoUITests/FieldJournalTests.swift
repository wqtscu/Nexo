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
        if dark { XCTAssertLessThan(value, 0.4, "Expected dark content in \(name)") }
        else { XCTAssertGreaterThan(value, 0.6, "Expected light content in \(name)") }
        #endif
    }

    private func checkExcerpt(_ text: String) {
        let preview = app.descendants(matching: .any)
            .matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch
        XCTAssertTrue(preview.waitForExistence(timeout: 10), "Missing excerpt \(text)")
    }

    private func enter(_ value: String, in label: String) {
        // SwiftUI reports a vertical TextField as a text view on some iOS releases.
        let match = NSPredicate(format: "label CONTAINS %@ OR placeholderValue == %@", label, label)
        let single = app.textFields.matching(match).firstMatch
        let field = single.exists ? single : app.textViews.matching(match).firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 5), "Missing input \(label)")
        if !field.isHittable { app.scrollViews.firstMatch.swipeUp() }
        field.tap()
        field.typeText(value)
    }

    private func checkPreview(status: String) throws -> (id: UUID, time: Date) {
        tap(app.buttons["分享预览"])
        let heading = "Nexo · 现场记录"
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
        tap(app.buttons["关闭"])
        return (id, time)
    }

    private func checkGuideAndCapture() {
        let example = app.buttons["field.example"]
        let wasEmpty = example.exists
        tap(wasEmpty ? example : app.buttons["field.help"])
        checkExcerpt("换了夹具，容量就下降了？")
        tap(app.buttons["完成"])
        if wasEmpty { XCTAssertTrue(example.waitForExistence(timeout: 10)) }
        tap(app.buttons["实验观察"])
        let save = app.buttons["field.save"]
        XCTAssertTrue(save.waitForExistence(timeout: 10))
        XCTAssertFalse(save.isEnabled)
        XCTAssertTrue(app.buttons["field.template"].exists)
        tap(app.buttons["取消"])
        tap(app.buttons["field.import"])
        let prepare = app.buttons["import.prepare"]
        XCTAssertTrue(prepare.waitForExistence(timeout: 10))
        XCTAssertFalse(prepare.isEnabled)
        tap(app.buttons["取消"])
    }

    private func checkResearchQuestion() {
        tap(app.buttons["handoff.ask"])
        checkExcerpt("设计一个能区分它们的对照")
        tap(app.buttons["handoff.format"])
        let text = app.descendants(matching: .any)
            .matching(NSPredicate(format: "label BEGINSWITH %@", "Nexo · 现场记录")).firstMatch
        XCTAssertTrue(text.waitForExistence(timeout: 10))
        let lines = text.label.components(separatedBy: "\n")
        guard lines.count == 11 else { return XCTFail("Missing question after the nine-line record") }
        XCTAssertEqual(lines[7], "下一步：\(next)")
        XCTAssertEqual(lines[8], "状态：待跟进")
        XCTAssertTrue(lines[9].isEmpty)
        XCTAssertTrue(lines[10].contains("推翻原来的猜想"))
        XCTAssertTrue(app.buttons["handoff.copy"].isEnabled)
        tap(app.buttons["关闭"])
    }

    // Floating iPad tabs are buttons outside the TabBar accessibility hierarchy.
    private func selectTab(_ label: String) {
        tap(app.buttons.matching(NSPredicate(format: "label == %@", label)).firstMatch)
    }

    private func checkProject() {
        selectTab("项目")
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
        enter(title, in: "标题")
        enter(project, in: "项目或批次")
        enter(observation, in: "观察")
        enter(reason, in: "判断依据")
        enter(next, in: "下一步")
        tap(save)
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        checkExcerpt(observation)
        capture("02-journal")
        tap(row)
        XCTAssertTrue(app.buttons["分享预览"].waitForExistence(timeout: 10))
        capture("03-detail")
        let original = try checkPreview(status: "待跟进")
        checkResearchQuestion()
        checkProject()

        selectTab("跟进")
        checkExcerpt(next)
        tap(row)
        XCTAssertTrue(app.buttons["标记已复核"].waitForExistence(timeout: 10))
        capture("04-followup")
        tap(app.buttons["标记已复核"])
        let removed = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: row)
        wait(for: [removed], timeout: 10)

        app.terminate()
        XCUIDevice.shared.appearance = .dark
        app.launch()
        tap(row)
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
        selectTab("跟进")
        checkExcerpt(next)
        XCTAssertEqual(XCUIDevice.shared.appearance, .dark)
        capture("05-dark", dark: true)
        tap(row)
        let restored = try checkPreview(status: "待跟进")
        XCTAssertEqual(restored.id, original.id)
        XCTAssertGreaterThan(restored.time, reviewed.time)

        #if targetEnvironment(simulator)
        // Only the disposable CI simulator may receive a synthetic clipboard item.
        if ProcessInfo.processInfo.environment["SIMULATOR_DEVICE_NAME"] == "NexoQA" {
            app.terminate()
            app.launchArguments = normalArguments
            app.launch()
            tap(row)
            tap(app.buttons["标记已复核"])
            XCTAssertTrue(app.buttons["移回待跟进"].waitForExistence(timeout: 10))
            let latest = try checkPreview(status: "已复核")
            XCTAssertEqual(latest.id, original.id)
            checkTrimmedEdit()
            try checkReviewedHandoff(id: latest.id, time: latest.time)
        }
        #endif
    }

    func testSavingUnderAnotherProjectOpensTheRecordAndItsProject() throws {
        continueAfterFailure = false
        let source = "Batch \(Int.random(in: 100000...999999))"
        let imported = title + "\nRepeat control"
        let newTitle = "Study \(Int.random(in: 100000...999999))"
        app.launch()
        tap(app.buttons["field.import"])
        let text = app.descendants(matching: .any)["import.text"].firstMatch
        tap(text)
        text.typeText(imported)
        tap(app.buttons["import.prepare"])
        let save = app.buttons["field.save"]
        XCTAssertTrue(save.waitForExistence(timeout: 10))
        enter(source, in: "项目或批次")
        tap(save)
        tap(row)
        XCTAssertTrue(app.staticTexts[title].waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts[imported].exists)

        selectTab("项目")
        tap(app.buttons.matching(NSPredicate(format: "label CONTAINS %@", source)).firstMatch)
        tap(app.buttons["project.create"])
        let project = app.textFields["field.project"]
        XCTAssertTrue(project.waitForExistence(timeout: 10))
        XCTAssertEqual(project.value as? String, source)
        enter(newTitle, in: "标题")
        project.tap()
        project.typeText("B")
        let destination = try XCTUnwrap(project.value as? String)
        XCTAssertNotEqual(destination, source)
        tap(save)
        XCTAssertTrue(app.buttons["分享预览"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts[newTitle].exists)
        XCTAssertTrue(app.staticTexts[destination].exists)
        tap(app.navigationBars.buttons.firstMatch)
        XCTAssertTrue(app.buttons["project.create"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts[destination].exists)
        checkExcerpt(newTitle)
        XCTAssertFalse(row.exists)
    }

    #if targetEnvironment(simulator)
    private func checkTrimmedEdit() {
        tap(app.buttons["编辑"])
        let field = app.textFields["field.project"]
        XCTAssertTrue(field.waitForExistence(timeout: 10))
        field.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.5)).tap()
        field.typeText(" ")
        XCTAssertEqual(field.value as? String, project + " ")
        XCTAssertFalse(app.buttons["field.save"].isEnabled)
        tap(app.buttons["取消"])
        XCTAssertTrue(app.buttons["field.save"].waitForNonExistence(timeout: 5))
    }

    private func checkReviewedHandoff(id: UUID, time: Date) throws {
        selectTab("跟进")
        let paste = app.descendants(matching: .any)["followup.paste"]
        XCTAssertTrue(paste.waitForExistence(timeout: 10))
        XCTAssertFalse(row.exists)
        let advice = "Repeat with a second fixture"
        let reply = ["Nexo · 桌面建议", "编号：\(id.uuidString.lowercased())",
                     "记录时间：\(time.ISO8601Format())", "", advice].joined(separator: "\r\n")
        UIPasteboard.general.setItems([["public.utf8-plain-text": reply]],
                                      options: [.localOnly: true, .expirationDate: Date().addingTimeInterval(120)])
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
        tap(row)
        XCTAssertTrue(app.staticTexts[next + "\n" + advice].waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["移回待跟进"].exists)
        print("Reviewed handoff confirmed and reloaded")
    }
    #endif
}
