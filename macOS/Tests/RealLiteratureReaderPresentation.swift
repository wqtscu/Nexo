import AppKit
import PDFKit
import SwiftUI

@MainActor func saveReaderView(_ view: NSView, to url: URL) throws {
    guard let bitmap = view.bitmapImageRepForCachingDisplay(in: view.bounds) else {
        throw CocoaError(.fileWriteUnknown)
    }
    view.cacheDisplay(in: view.bounds, to: bitmap)
    guard let png = bitmap.representation(using: .png, properties: [:]) else {
        throw CocoaError(.fileWriteUnknown)
    }
    try png.write(to: url, options: .atomic)
}

/// Optional local acceptance with a human-marked PDFKit reading order and real translations.
/// The manifest and the papers it references stay in the local acceptance directory.
@MainActor enum RealLiteratureReaderPresentation {
    private struct Manifest: Decodable { let papers: [Paper] }
    private struct Paper: Decodable {
        let name: String
        let translation: String
        let selections: [Term]
        let citations: [Citation]
        let unavailable: [Unmatched]?
    }
    private struct Term: Decodable {
        let name: String
        let row: String
        let pdf: String
        let chinese: String
        let occurrence: Int?
        let capture: Bool?
    }
    private struct Citation: Decodable {
        let name: String
        let answer: String
        let page: Int
        let pdf: String
    }
    private struct Unmatched: Decodable {
        let name: String
        let page: Int
        let quote: String
    }
    private static func issue(_ text: String) -> NSError {
        NSError(domain: "NexoReaderAcceptance", code: 1, userInfo: [NSLocalizedDescriptionKey: text])
    }
    private static func json(_ url: URL) throws -> [String: Any] {
        guard let data = try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any] else {
            throw issue("Invalid reader artifact \(url.lastPathComponent)")
        }
        return data
    }
    private static func settle(_ view: NSView, seconds: TimeInterval = 0.12) {
        let deadline = Date(timeIntervalSinceNow: seconds)
        repeat {
            view.layoutSubtreeIfNeeded()
            RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.012))
        } while Date() < deadline
    }
    private static func child<T: NSView>(_ view: NSView, _ type: T.Type) -> T? {
        if let view = view as? T { return view }
        return view.subviews.lazy.compactMap { child($0, type) }.first
    }
    // Find the independently marked occurrence exactly as it is printed in the PDFKit text layer.
    // This intentionally does not reuse Nexo's PDFQuoteLocator or its normalization.
    private static func occurrence(_ quote: String, in source: String, number: Int = 1) throws -> NSRange {
        guard number > 0, !quote.isEmpty else { throw issue("Empty expected range") }
        let text = source as NSString
        var start = 0, result = NSRange()
        for _ in 0..<number {
            result = text.range(of: quote, options: .literal, range: NSRange(location: start, length: text.length - start))
            guard result.location != NSNotFound else { throw issue("Expected occurrence \(number) missing for \(quote)") }
            start = NSMaxRange(result)
        }
        return result
    }
    private static func visibleText(_ source: String) -> String {
        source.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
    }
    // PDFKit includes the terminal newline in a line-ending selection's range
    // even when its string and painted glyphs stop at the final letter.
    private static func coversSameGlyphs(_ actual: NSRange?, _ expected: NSRange, in source: String) -> Bool {
        guard let actual else { return false }
        if actual == expected { return true }
        let text = source as NSString, glyphs = CharacterSet.whitespacesAndNewlines.inverted
        func trimmed(_ range: NSRange) -> NSRange? {
            guard range.location != NSNotFound, NSMaxRange(range) <= text.length else { return nil }
            let first = text.rangeOfCharacter(from: glyphs, options: [], range: range)
            guard first.location != NSNotFound else { return nil }
            return NSUnionRange(first, text.rangeOfCharacter(from: glyphs, options: .backwards, range: range))
        }
        guard let extent = trimmed(expected) else { return false }
        return trimmed(actual) == extent
    }

    static func run(manifest url: URL, output: URL) throws {
        let manifest = try JSONDecoder().decode(Manifest.self, from: Data(contentsOf: url))
        let base = url.deletingLastPathComponent()
        var checks = [[String: Any]]()
        func record(_ name: String, _ passed: Bool, _ detail: [String: Any]) {
            checks.append(detail.merging(["case": name, "passed": passed]) { _, value in value })
            print("\(passed ? "PASS" : "FAIL") \(name)")
        }
        for paper in manifest.papers {
            let translation = try json(base.appendingPathComponent(paper.translation))
            let pairs = translation.objects("rows").map(ReadingUnit.init)
            let pageNumber = translation.int("page")
            guard pageNumber > 0, !pairs.isEmpty else {
                throw issue("Expected a saved page translation for \(paper.name)")
            }
            let state = ReaderInteraction(pairs: pairs, pdf: translation.string("path"), page: pageNumber)
            let host = NSHostingView(rootView: ReaderScreen(state: state).environmentObject(WorkspaceModel())
                .frame(width: 1040, height: 720))
            let window = NSWindow(contentRect: NSRect(x: -16000, y: -16000, width: 1040, height: 720),
                                  styleMask: .borderless, backing: .buffered, defer: false)
            window.contentView = host
            defer { window.contentView = nil }
            let deadline = Date(timeIntervalSinceNow: 6)
            while child(host, LiteraturePDFPreview.PreviewView.self)?.pdf.document == nil && Date() < deadline {
                settle(host)
            }
            guard let field = child(host, SelectableTranslation.TextView.self),
                  let preview = child(host, LiteraturePDFPreview.PreviewView.self),
                  let document = preview.pdf.document, let sourcePage = document.page(at: pageNumber - 1),
                  let original = sourcePage.string, let layout = field.layoutManager else {
                throw issue("The native reader could not open \(paper.name)")
            }
            let translated = TranslatedPage(pairs)
            func mark(on page: PDFPage) -> (range: NSRange, visible: Bool, text: String) {
                guard let selected = preview.pdf.highlightedSelections?.first,
                      selected.pages.count == 1, selected.pages.first === page,
                      selected.numberOfTextRanges(on: page) > 0 else {
                    return (NSRange(location: NSNotFound, length: 0), false, "")
                }
                let lines = selected.selectionsByLine()
                let visible = !lines.isEmpty && lines.allSatisfy { line in
                    let rect = preview.pdf.convert(line.bounds(for: page), from: page)
                    return !rect.isEmpty && rect.intersects(preview.pdf.visibleRect)
                }
                let count = selected.numberOfTextRanges(on: page)
                return (NSUnionRange(selected.range(at: 0, on: page), selected.range(at: count - 1, on: page)),
                        visible, selected.string ?? "")
            }
            for term in paper.selections {
                guard let index = pairs.firstIndex(where: { $0.id == term.row }) else {
                    throw issue("Missing expected translated unit \(term.row)")
                }
                let targetPDF = try occurrence(term.pdf, in: original, number: term.occurrence ?? 1)
                let relative = try occurrence(term.chinese, in: pairs[index].translation)
                let targetChinese = NSRange(location: translated.ranges[index].location + relative.location, length: relative.length)
                let name = "\(paper.name)-\(term.name)"
                preview.pdf.clearSelection()
                field.setSelectedRange(NSRange(location: 0, length: 0))
                state.target = nil
                settle(host)
                field.scrollRangeToVisible(targetChinese)
                field.setSelectedRange(targetChinese)
                settle(host)
                let chineseToPDF = mark(on: sourcePage)
                record(name + "-zh-en", chineseToPDF.visible && coversSameGlyphs(chineseToPDF.range, targetPDF, in: original) &&
                       visibleText(chineseToPDF.text) == visibleText(term.pdf),
                       ["expected": NSStringFromRange(targetPDF), "actual": NSStringFromRange(chineseToPDF.range),
                        "page": pageNumber, "text": String(chineseToPDF.text.prefix(120)), "visible": chineseToPDF.visible])
                if term.capture == true { try saveReaderView(host, to: output.appendingPathComponent(name + "-zh-en.png")) }

                state.target = nil
                field.setSelectedRange(NSRange(location: 0, length: 0))
                guard let selection = sourcePage.selection(for: targetPDF) else { throw issue("PDF selection unavailable for \(name)") }
                preview.pdf.go(to: selection)
                preview.pdf.setCurrentSelection(selection, animate: false)
                settle(host)
                var highlighted = NSRange(location: NSNotFound, length: 0)
                let color = layout.temporaryAttribute(.backgroundColor, atCharacterIndex: targetChinese.location, effectiveRange: &highlighted)
                if color == nil { highlighted = NSRange(location: NSNotFound, length: 0) }
                let selectedSource = state.selection?.page == pageNumber && coversSameGlyphs(state.selection?.range, targetPDF, in: original) &&
                    visibleText(state.selection?.text ?? "") == visibleText(term.pdf)
                let visible: Bool
                if color != nil, let container = field.textContainer {
                    let glyphRange = layout.glyphRange(forCharacterRange: highlighted, actualCharacterRange: nil)
                    let rect = layout.boundingRect(forGlyphRange: glyphRange, in: container)
                        .offsetBy(dx: field.textContainerOrigin.x, dy: field.textContainerOrigin.y)
                    visible = !rect.isEmpty && rect.intersects(field.visibleRect)
                } else { visible = false }
                record(name + "-en-zh", selectedSource && visible && highlighted == targetChinese,
                       ["expected": NSStringFromRange(targetChinese), "actual": NSStringFromRange(highlighted),
                        "page": state.selection?.page ?? 0, "sourceSelection": selectedSource, "visible": visible])
                if term.capture == true { try saveReaderView(host, to: output.appendingPathComponent(name + "-en-zh.png")) }
            }
            for test in paper.citations {
                let answer = try json(base.appendingPathComponent(test.answer))
                guard let citation = answer.objects("citations").first, let page = document.page(at: test.page - 1),
                      let text = page.string else { throw issue("Missing reader answer for \(test.name)") }
                let expected = try occurrence(test.pdf, in: text)
                preview.pdf.clearSelection()
                state.target = .init(page: citation.int("page"), quote: citation.string("quote"), context: citation.string("context"))
                settle(host, seconds: 0.35)
                let result = mark(on: page)
                let covered = NSIntersectionRange(result.range, expected) == expected &&
                    result.range.length <= expected.length + 10 && visibleText(result.text).contains(visibleText(test.pdf))
                let actualPage = preview.pdf.currentPage.map { document.index(for: $0) + 1 } ?? 0
                let name = "\(paper.name)-\(test.name)"
                record(name, citation.int("page") == test.page && actualPage == test.page && result.visible && covered,
                       ["page": actualPage, "expected": NSStringFromRange(expected), "actual": NSStringFromRange(result.range),
                        "visible": result.visible, "status": preview.status.stringValue])
                try saveReaderView(host, to: output.appendingPathComponent(name + ".png"))
            }
            for test in paper.unavailable ?? [] {
                state.target = .init(page: test.page, quote: test.quote, context: "")
                settle(host)
                let actualPage = preview.pdf.currentPage.map { document.index(for: $0) + 1 } ?? 0
                let empty = preview.pdf.highlightedSelections?.isEmpty != false
                record("\(paper.name)-\(test.name)", actualPage == test.page && empty && !preview.status.isHidden,
                       ["page": actualPage, "empty": empty, "status": preview.status.stringValue])
            }
        }
        let passes = checks.filter { $0["passed"] as? Bool == true }.count
        let summary: [String: Any] = ["count": checks.count, "passed": passes, "checks": checks]
        let data = try JSONSerialization.data(withJSONObject: summary, options: [.prettyPrinted, .sortedKeys])
        try data.write(to: output.appendingPathComponent("native-reader.json"), options: .atomic)
        guard !checks.isEmpty, passes == checks.count else {
            throw issue("Verified \(passes) of \(checks.count) native-reader interactions")
        }
    }
}
