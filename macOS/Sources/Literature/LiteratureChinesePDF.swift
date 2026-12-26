import AppKit
import CoreText
import PDFKit
import SwiftUI
import UniformTypeIdentifiers
import Vision

/// Produces an independent copy, keeping the source page coordinate system.
enum ChinesePDFEdition {
    static let fontScaleKey = "literatureTranslationFontPercent"
    static let fontSizes = [80, 90, 100, 115, 130]
    private static let sourceLineVerticalPadding: CGFloat = 1.1

    struct Result {
        let data: Data
        let replaced: Int
        let skipped: Int
        let text: String
        let glyphs: [GlyphLine]
        let unplacedProse: [UnplacedProse]
        let citationLinks: [CitationLink]
    }

    struct CitationLink {
        let bounds: CGRect
        let destination: PDFInlineFormulaTypography.Destination
    }

    struct UnplacedProse: Identifiable, Equatable {
        let id: Int
        let text: String
    }

    // Quartz replays the original page before drawing the Chinese type.
    // Pair selection with the actual Chinese glyph positions instead of the covered text layer.
    struct GlyphLine {
        let range: NSRange
        let bounds: CGRect
        let stops: [CGFloat]

        func bounds(for selection: NSRange) -> CGRect? {
            let selected = NSIntersectionRange(range, selection)
            guard selected.length > 0 else { return nil }
            let a = stops[selected.location - range.location]
            let b = stops[NSMaxRange(selected) - range.location]
            guard abs(a - b) > 0.2 else { return nil }
            return CGRect(x: min(a, b), y: bounds.minY, width: abs(b - a), height: bounds.height)
        }

        func offset(at x: CGFloat) -> Int {
            let offset = stops.indices.dropLast().min { a, b in
                abs((stops[a] + stops[a+1])/2 - x) < abs((stops[b] + stops[b+1])/2 - x)
            } ?? 0
            return range.location + offset
        }
    }

    private struct Line {
        let original: CGRect
        let translated: CTLine?
        var placement: CGRect?
        var inkCenter: CGFloat?
        var textBounds: CGRect { placement ?? original }

        var clipBounds: CGRect { textBounds.insetBy(dx: -0.15, dy: -0.1) }

        var baseline: CGPoint {
            var ascent: CGFloat = 0, descent: CGFloat = 0
            if let translated {
                CTLineGetTypographicBounds(translated, &ascent, &descent, nil)
            }
            return CGPoint(x: textBounds.minX + 0.1,
                           y: textBounds.midY - (inkCenter ?? (ascent - descent) / 2))
        }

        var inkBounds: CGRect {
            guard let translated else { return .null }
            let path = CTLineGetBoundsWithOptions(translated, .useGlyphPathBounds)
            let origin = baseline
            return path.offsetBy(dx: origin.x, dy: origin.y).intersection(clipBounds)
        }
    }
    private typealias FittedLines = (lines:[Line],pointSize:CGFloat)
    private struct Passage {
        var range: NSRange
        var rects: [CGRect]
        var inline: PDFInlineFormulaTypography.Layout
        var role: ReadingUnit.Role
        var parts: [(local: NSRange, global: Int, emphasized: Bool)]
        var usedPrintedFallback = false
        var samplesPaperMargins = false
        var ligatureGaps: [CGRect] = []

        var usesBodyFont: Bool { role == .body || role == .abstract }
        var usesFallbackLayout: Bool { usedPrintedFallback || samplesPaperMargins }
        var bounds: CGRect { rects.reduce(CGRect.null) { $0.union($1) } }
        var maxLineWidth: CGFloat { rects.map(\.width).max() ?? 0 }

        var canReflow: Bool {
            usesBodyFont && zip(rects, rects.dropFirst()).allSatisfy { before, after in
                after.midY <= before.midY + before.height * 0.5
            }
        }

        // A short translation can finish in the first column. Keep the
        // continuation's later slots for covering the English source.
        func fitsBeforeColumnBreak(_ lines: [Line]) -> Bool {
            guard usesBodyFont,
                  let lastInk = lines.lastIndex(where: { $0.translated != nil }),
                  let wrap = rects.indices.dropFirst().first(where: { i in
                      rects[i].midY > rects[i-1].midY + rects[i-1].height * 0.5
                  }),
                  lastInk < wrap,
                  let columnRight = rects[..<wrap].map(\.maxX).max() else { return false }
            return rects[wrap].minX > columnRight + 4
        }
    }

    static func render(_ page: PDFPage, rows: [ReadingUnit], fontPercent: Int = 100) -> Result? {
        let fontScale = CGFloat(fontSizes.contains(fontPercent) ? fontPercent : 100) / 100
        let printable: Set<ReadingUnit.Role> = [.title, .heading, .abstract, .body, .caption]
        let translated = TranslatedPage(rows)
        let requested = translated.units.indices.filter {
            let unit = translated.units[$0]
            return printable.contains(unit.role) && (unit.original != unit.translation || unit.role == .heading)
        }
        guard !requested.isEmpty, page.rotation == 0,
              let ref = page.pageRef, let text = page.string, !text.isEmpty else { return nil }
        var media = page.bounds(for: .mediaBox)
        var crop = page.bounds(for: .cropBox)
        guard media.width > 0, media.height > 0, media.width <= 3000, media.height <= 3000 else { return nil }
        guard let paper = PaperBackground(page: ref, box: media) else { return nil }
        let index = PDFQuoteLocator.PageIndex(text)
        lazy var printedIndex = PDFQuoteLocator.PageIndex(PDFQuoteLocator.joinedChemicalCharges(joinDetachedCitations(text, on: page), on: page))
        lazy var wrappedIndex = PDFQuoteLocator.PageIndex(text, wordHyphens: true)
        let longQuotes = requested.map { translated.units[$0].original }.filter { $0.count >= 32 }
        let likelyDuplicateLayer = longQuotes.count - Set(longQuotes).count >= max(4, longQuotes.count / 8)
        lazy var visibleText = PrintedPageText(page: ref, crop: crop, detailed: likelyDuplicateLayer)
        let fullText = text as NSString
        lazy var formulas = PDFInlineFormulaTypography(page: page)
        var passages: [Passage] = []
        var fallbackPassages: [Passage] = []
        var visibleAliases: [NSRange: Int] = [:]
        var inspectedQuotes: Set<String> = []
        for rowIndex in requested {
            let row = translated.units[rowIndex]
            let zh = translated.ranges[rowIndex]
            let isHeading = row.role == .heading && row.original.count <= 115 &&
                row.original.range(of:#"[.!?]\s+\p{L}"#,options:.regularExpression) == nil
            let emphasized = isHeading || row.role == .title
            let role = row.role == .heading && !isHeading ? .body : row.role
            let quote = layoutQuote(row.original)
            var matches = index.ranges(of: quote)
            var usedPrintedFallback = false
            if matches.isEmpty, let superscript = PDFQuoteLocator.superscriptMatch(quote, on: page, index: index) { matches = [superscript] }
            if matches.isEmpty { matches = printedIndex.ranges(of: quote) }
            if matches.isEmpty && quote.range(of: #"\p{L}[-‐‑]\s+\p{L}"#, options: .regularExpression) != nil {
                matches = wrappedIndex.ranges(of: quote)
            }
            if matches.count > 1, row.role == .heading,
               let heading=PDFQuoteLocator.standaloneHeading(row.original,in:fullText,matches:matches) {
                matches=[heading]
            }
            if matches.count > 1 && row.role == .title {
                let headings = matches.compactMap { range -> (NSRange, CGFloat)? in
                    guard let selection = page.selection(for: range),
                          let height = printedLines(selection,on:page).map(\.height).max() else { return nil }
                    return (range,height)
                }.sorted { $0.1 > $1.1 }
                if headings.count > 1 && headings[0].1 > headings[1].1 * 1.22 {
                    matches = [headings[0].0]
                }
            }
            if matches.count > 1 {
                let neighbors = [rowIndex-1,rowIndex+1].filter{translated.units.indices.contains($0)}
                for neighbor in neighbors {
                    let context = neighbor < rowIndex ? translated.units[neighbor].original+" "+row.original :
                        row.original+" "+translated.units[neighbor].original
                    let surrounding = index.ranges(of:layoutQuote(context))
                    guard surrounding.count == 1 else {continue}
                    let supported = matches.filter {NSIntersectionRange($0,surrounding[0]) == $0}
                    if supported.count == 1 {matches=supported;break}
                }
            }
            if matches.count > 1, quote.count >= 32,
               let visible = visibleText?.uniqueVisibleRange(for: quote, matches: matches, on: page) {
                if let count = visibleAliases[visible] {
                    visibleAliases[visible] = count + 1
                    continue
                }
                visibleAliases[visible] = 0
                matches = [visible]
                usedPrintedFallback = true
            }
            let runs: [PDFSelection]
            if matches.count == 1, let selection = page.selection(for: matches[0]) {
                runs = [selection]
            } else if matches.isEmpty, let resolved = PDFQuoteLocator.reorderedProseRuns(
                quote, on: page, index: index, allowColumnWrap: true) {
                runs = resolved
            } else {
                // Some publisher PDFs leave multiple draft text streams in
                // the page. Verify all words of a passage in the visible
                // raster before recovering its coordinates.
                let normalProse = matches.isEmpty && (role == .body || role == .abstract) &&
                    quote.count >= 45 && quote.count <= 680 &&
                    quote.range(of: #"^[\p{Latin}\d\p{P} \u{FB00}-\u{FB06}–−]+$"#,options:.regularExpression) != nil &&
                    quote.range(of: #"[.!?]$"#,options:.regularExpression) != nil &&
                    row.translation.range(of:#"\p{Han}{2}"#,options:.regularExpression) != nil
                if (likelyDuplicateLayer || normalProse), [.body, .abstract, .caption].contains(role),
                   inspectedQuotes.insert(quote).inserted,
                   let rects = visibleText?.uniqueProseRects(for: quote),
                   rects.allSatisfy({ crop.contains($0) && paper.color(inside: $0) != nil }) {
                    fallbackPassages.append(Passage(range:NSRange(location:NSNotFound,length:0),rects:rects,
                        inline:formulas.layout(row.translation,original:row.original),role:role,
                        parts:[(NSRange(location:0,length:zh.length),zh.location,emphasized)],usedPrintedFallback:true))
                }
                continue
            }
            let rects = runs.flatMap { printedLines($0, on: page) }
            guard let range = runs.map({ $0.range(at: 0, on: page) }).reduce(nil as NSRange?, { span, next in
                guard next.location != NSNotFound, next.length > 0, NSMaxRange(next) <= fullText.length else {return span}
                return span.map { NSUnionRange($0, next) } ?? next
            }) else { continue }
            guard let first = rects.first, rects.count <= 36, rects.allSatisfy({crop.contains($0)}) else { continue }
            let clearPaper = rects.allSatisfy({paper.color(inside:$0) != nil})
            let samplesPaperMargins = !clearPaper && !usedPrintedFallback && runs.count == 1 &&
                (role == .body || role == .abstract) && supportsMarginSampling(rects, quote:quote, in:crop) &&
                rects.allSatisfy({paper.color(inside:$0,samplingMargins:true) != nil})
            guard clearPaper || samplesPaperMargins else { continue }
            let ligatureGaps = runs.count == 1 && matches.count == 1 && !usedPrintedFallback
                ? confirmedLigatureGaps(runs[0], on:page, range:range, source:fullText, quote:quote) : []
            let inline = formulas.layout(row.translation,original:row.original,sourceRange:range)
            if !usedPrintedFallback, !samplesPaperMargins, var prior = passages.last, let tail = prior.rects.last,
               prior.rects.count + rects.count <= 60, NSMaxRange(prior.range) <= range.location {
                let gap = fullText.substring(with: NSRange(location: NSMaxRange(prior.range),
                    length: range.location - NSMaxRange(prior.range))).trimmingCharacters(in: .whitespacesAndNewlines)
                let stackedLimits = first.minX >= tail.maxX-max(tail.height,first.height) &&
                    row.original.range(of:#"^\d+\s+\p{L}"#,options:.regularExpression) != nil &&
                    fullText.substring(with:prior.range).range(of:#"[∫∑]\s*\d+\s*$"#,options:.regularExpression) != nil
                let sameLine = shareLine(first, tail) && (first.minX >= tail.maxX - 2 || stackedLimits)
                let nextLine = first.midY < tail.midY && tail.midY-first.midY < max(first.height,tail.height)*2.1 &&
                    abs(first.minX - prior.rects[0].minX) < crop.width*0.21
                let startsIndented = first.minX > (prior.rects.map(\.minX).min() ?? tail.minX)+first.height*0.55
                let extendsProse = nextLine && prior.role == role && (prior.usesBodyFont || prior.role == .caption) &&
                    !(row.paragraph && startsIndented)
                if gap.isEmpty && ((sameLine && prior.role == role) || extendsProse) {
                    prior.range = NSUnionRange(prior.range, range)
                    prior.ligatureGaps.append(contentsOf:ligatureGaps)
                    prior.parts.append((NSRange(location:prior.inline.text.utf16.count,length:zh.length),zh.location,emphasized))
                    prior.inline.append(inline)
                    if sameLine { prior.rects[prior.rects.count-1] = tail.union(first); prior.rects.append(contentsOf:rects.dropFirst()) }
                    else { prior.rects.append(contentsOf:rects) }
                    passages[passages.count-1] = prior
                    continue
                }
            }
            let passage = Passage(range:range,rects:rects,inline:inline,role:role,
                parts:[(NSRange(location:0,length:zh.length),zh.location,emphasized)],usedPrintedFallback:usedPrintedFallback,
                samplesPaperMargins:samplesPaperMargins,ligatureGaps:ligatureGaps)
            if passage.usesFallbackLayout { fallbackPassages.append(passage) }
            else { passages.append(passage) }
        }
        // Resolve omissions after the regular layout so a fallback cannot
        // displace another passage or change the existing column's font size.
        passages.append(contentsOf: fallbackPassages)
        var paints: [Line] = []
        var fills: [CGColor] = []
        var gapFills: [(CGRect,CGColor)] = []
        var paintedInk: [CGRect] = []
        var glyphs: [GlyphLine] = []
        var citationLinks: [CitationLink] = []
        var replaced = 0
        var mappedDuplicateCount = 0
        var previousProse: (source: Passage, bottom: CGFloat)?
        let legends = passages.filter { !$0.usesFallbackLayout && $0.role == .caption && $0.maxLineWidth > crop.width * 0.18 }.map(\.bounds)
        let broadProse = passages.filter { !$0.usesFallbackLayout && $0.usesBodyFont && $0.maxLineWidth > crop.width * 0.24 }
        let illustrations = legends.compactMap { legend -> ClosedRange<CGFloat>? in
            let bottom = legend.maxY + 1
            let top = broadProse.flatMap(\.rects).filter { $0.width > crop.width * 0.24 && $0.minY >= bottom }
                .map(\.minY).min() ?? crop.maxY
            return top-bottom >= crop.height * 0.05 ? bottom...top : nil
        }
        var preservedLabels: Set<Int> = []
        passages = passages.compactMap { source in
            guard source.usesBodyFont else { return source }
            var block = source
            let bounds = block.bounds
            if block.maxLineWidth < crop.width * 0.24, illustrations.contains(where: {
                $0.contains(bounds.minY) && $0.contains(bounds.maxY)
            }) {
                preservedLabels.formUnion(block.parts.map(\.global))
                return nil
            }
            // A legend can start in one column and continue in the other.
            // Use the printed band, leaving the following prose in body style.
            if legends.contains(where: { band in
                let range=band.minY-3...band.maxY+3
                return range.contains(bounds.minY) && range.contains(bounds.maxY) &&
                    block.rects.allSatisfy { $0.height <= 11.5 }
            }) { block.role = .caption }
            return block
        }
        let fitted = passages.map { block in
            fit(block.inline,in:block.rects,bold:block.parts.filter(\.emphasized).map(\.local),scale:fontScale)
        }
        // Use one body size on the paper, capped by the available space on the
        // page. Short fragments share their surrounding line before measuring.
        let preferredBodySize = 7.25 * fontScale
        let bodySize = min(preferredBodySize,zip(passages,fitted).compactMap { block, layout in
            block.usesBodyFont && !block.usesFallbackLayout ? layout?.pointSize : nil
        }.min() ?? preferredBodySize)
        let preferredCaptionSize = 6.4 * fontScale
        let captionSize = min(preferredCaptionSize,zip(passages,fitted).compactMap { block, layout in
            block.role == .caption && !block.usesFallbackLayout ? layout?.pointSize : nil
        }.min() ?? preferredCaptionSize)
        for (index, block) in passages.enumerated() {
            let initial = fitted[index]
            guard let initial,
                  !block.rects.contains(where: { rect in paints.contains { printedCollision($0.original, rect) } })
            else { previousProse = nil; continue }
            let bold = block.parts.filter(\.emphasized).map(\.local)
            let preferred = block.usesBodyFont ? bodySize : block.role == .caption ? captionSize : initial.pointSize
            let pointSize = block.usesFallbackLayout ? min(preferred, initial.pointSize) : preferred
            let result = pointSize == initial.pointSize ? initial :
                fit(block.inline,in:block.rects,bold:bold,scale:fontScale,at:pointSize)
            guard var lines = result?.lines else { previousProse = nil; continue }
            let colors = lines.compactMap { paper.color(inside:$0.original,samplingMargins:block.samplesPaperMargins) }
            guard colors.count == lines.count else { previousProse = nil; continue }
            let canReflow = block.canReflow
            if !block.usesFallbackLayout, canReflow || block.fitsBeforeColumnBreak(lines),
               let firstText = lines.first(where: { $0.translated != nil }) {
                if let previousProse, let tail = previousProse.source.rects.last,
                   let head = block.rects.first, NSMaxRange(previousProse.source.range) <= block.range.location {
                    let originalGap = tail.minY - head.maxY
                    let continuesLine = abs(head.midY - tail.midY) < min(head.height, tail.height) * 0.32 &&
                        head.minX >= tail.maxX - 2
                    let previousLeft = previousProse.source.rects.map(\.minX).min() ?? tail.minX
                    let currentLeft = block.rects.map(\.minX).min() ?? head.minX
                    let gap = NSRange(location: NSMaxRange(previousProse.source.range),
                                      length: block.range.location - NSMaxRange(previousProse.source.range))
                    if (continuesLine ? canReflow : originalGap >= -2 && originalGap <= max(head.height, tail.height)),
                       abs(previousLeft - currentLeft) < crop.width * 0.12,
                       fullText.substring(with: gap).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                        let spacing = max(2, min(5, originalGap))
                        let rise = max(0, previousProse.bottom - spacing - firstText.original.maxY)
                        var lifted = lines
                        if continuesLine, rise > 0, let widest = block.rects.max(by: { $0.width < $1.width }),
                           head.width < widest.width {
                            var layout = block.rects
                            layout[0] = CGRect(x: widest.minX, y: head.minY, width: widest.width, height: head.height)
                            if let reflowed = fit(block.inline,in:layout,bold:bold,scale:fontScale,at:pointSize) {
                                lifted = zip(block.rects, reflowed.lines).map { original, line in
                                    Line(original:original,translated:line.translated,placement:line.textBounds,inkCenter:line.inkCenter)
                                }
                            }
                        }
                        for i in lifted.indices where lifted[i].translated != nil {
                            lifted[i].placement = lifted[i].textBounds.offsetBy(dx: 0, dy: rise)
                        }
                        // A lifted line may fill whitespace above its source,
                        // but must leave later source lines available for their own translations.
                        if rise > 0 {
                            let remaining = passages[(index + 1)...].flatMap(\.rects)
                            let paperBackground = canReflow || lifted.allSatisfy {
                                $0.translated == nil || paper.color(inside: $0.textBounds) != nil
                            }
                            if paperBackground, inkFits(lifted, crop: crop, avoiding: paintedInk + remaining) {
                                lines = lifted
                            }
                        }
                    }
                }
            }
            if !inkFits(lines, crop: crop, avoiding: paintedInk) {
                // A larger font can use the leading above and below its
                // source slot. Refit in the original slots before giving up
                // a passage that already has a verified source anchor.
                let minimum = min(4.8, pointSize)
                let sizes = Array(stride(from:pointSize,to:minimum,by:-0.25)) + [minimum]
                guard let safe = sizes.lazy.compactMap({ size in
                    fit(block.inline,in:block.rects,bold:bold,scale:fontScale,at:size,useLineRoom:false)?.lines
                }).first(where: { inkFits($0, crop: crop, avoiding: paintedInk) })
                else { previousProse = nil; continue }
                lines = safe
            }
            if !block.usesFallbackLayout, block.canReflow,
               let bottom = lines.filter({$0.translated != nil}).map({$0.textBounds.minY}).min() {
                previousProse = (block,bottom)
            } else { previousProse = nil }
            if block.usedPrintedFallback {
                mappedDuplicateCount += visibleAliases[block.range, default: 0]
            }
            fills.append(contentsOf: colors)
            for gap in block.ligatureGaps where crop.contains(gap) {
                if let paperColor = paper.color(inside:gap,samplingMargins:true) {
                    let cover = gap.insetBy(dx:0,dy:-sourceLineVerticalPadding).intersection(crop)
                    gapFills.append((cover,paperColor))
                }
            }
            paints.append(contentsOf: lines)
            paintedInk.append(contentsOf: lines.map(\.inkBounds).filter { !$0.isEmpty })
            replaced += block.parts.count
            let paragraph = block.inline.text as NSString
            for paint in lines {
                guard let line = paint.translated else { continue }
                let textBounds = paint.textBounds
                let stringRange = CTLineGetStringRange(line)
                let lineRange = NSRange(location: stringRange.location, length: stringRange.length)
                for link in block.inline.links {
                    let overlap=NSIntersectionRange(lineRange,link.range)
                    guard overlap.length>0 else { continue }
                    let left=paint.baseline.x+CTLineGetOffsetForStringIndex(line,overlap.location,nil)
                    let right=paint.baseline.x+CTLineGetOffsetForStringIndex(line,NSMaxRange(overlap),nil)
                    if right>left {
                        citationLinks.append(CitationLink(bounds:CGRect(x:left,y:paint.inkBounds.minY,width:right-left,height:paint.inkBounds.height),
                            destination:link.destination))
                    }
                }
                for part in block.parts {
                    let overlap = NSIntersectionRange(lineRange, part.local)
                    guard overlap.length > 0 else { continue }
                    let x = textBounds.minX + 0.1
                    let stops = (overlap.location...NSMaxRange(overlap)).map { index in
                        let offset = CTLineGetOffsetForStringIndex(line, index, nil)
                        // Inside a surrogate pair or combining cluster,
                        // Core Text can return the start of the entire line.
                        if offset == 0, index > lineRange.location, index < paragraph.length {
                            let cluster = paragraph.rangeOfComposedCharacterSequence(at:index)
                            if cluster.location < index {
                                return x + CTLineGetOffsetForStringIndex(line, cluster.location, nil)
                            }
                        }
                        return x + offset
                    }
                    guard let first = stops.min(), let last = stops.max(), last > first else { continue }
                    let ink = paint.inkBounds
                    guard !ink.isEmpty else { continue }
                    let bounds = CGRect(x:first,y:ink.minY,width:last-first,height:ink.height)
                    glyphs.append(GlyphLine(range:NSRange(location:part.global + overlap.location - part.local.location,
                        length:overlap.length),bounds:bounds,stops:stops))
                }
            }
        }
        guard replaced > 0 else { return nil }
        let buffer = NSMutableData()
        guard let consumer = CGDataConsumer(data: buffer as CFMutableData),
              let context = CGContext(consumer: consumer, mediaBox: &media, nil) else { return nil }
        let info = [kCGPDFContextMediaBox as String: Data(bytes: &media, count: MemoryLayout<CGRect>.size),
                    kCGPDFContextCropBox as String: Data(bytes: &crop, count: MemoryLayout<CGRect>.size)] as CFDictionary
        context.beginPDFPage(info)
        context.drawPDFPage(ref)
        for (line, color) in zip(paints, fills) {
            context.setFillColor(color)
            context.fill(line.original.insetBy(dx:-0.42,dy:-sourceLineVerticalPadding).intersection(crop))
        }
        for (gap, color) in gapFills {
            context.setFillColor(color)
            context.fill(gap)
        }
        for line in paints {
            guard let translated = line.translated else { continue }
            context.saveGState()
            context.clip(to: line.clipBounds)
            context.textMatrix = .identity
            context.textPosition = line.baseline
            CTLineDraw(translated, context)
            context.restoreGState()
        }
        context.endPDFPage()
        context.closePDF()
        return Result(data:buffer as Data, replaced:replaced,
            skipped:requested.count-replaced-preservedLabels.count-mappedDuplicateCount,
            text:translated.text, glyphs:glyphs,
            unplacedProse:unplacedProse(in:translated,glyphs:glyphs,preserved:preservedLabels),citationLinks:citationLinks)
    }

    static func unplacedProse(in page: TranslatedPage, glyphs: [GlyphLine] = [],
                              preserved: Set<Int> = []) -> [UnplacedProse] {
        func sourceKey(_ row: ReadingUnit) -> String {
            // Some invisible publisher drafts contain alternate word wraps.
            // Keep digit boundaries and compare with the same normalization
            // used for PDFKit selection.
            let joined = row.original.replacingOccurrences(of: #"(?<=\p{L})[-‐‑]\s+(?=\p{L})"#,
                                                           with:"",options:.regularExpression)
            return PDFQuoteLocator.comparisonKey(joined)
        }
        let prose: [UnplacedProse] = page.units.indices.compactMap { index in
            let row = page.units[index]
            guard row.role == .body || row.role == .abstract,
                  row.translation != row.original,
                  !preserved.contains(page.ranges[index].location),
                  row.translation.range(of:#"\p{Han}{2}"#,options:.regularExpression) != nil else { return nil }
            let words = row.original.split(whereSeparator:\.isWhitespace)
            let proseWords = words.filter { $0.filter(\.isLetter).count >= 2 }
            if proseWords.count >= 7, proseWords.count * 4 >= words.count * 3,
               row.original.range(of:#"[.!?][\s\p{Pe}]*$"#,options:.regularExpression) != nil {
                return UnplacedProse(id:index,text:row.translation)
            }
            return (formulaLeadIn(row) ?? abstractWithoutFooter(row)).map { UnplacedProse(id:index,text:$0) }
        }
        var present = Set(page.units.indices.filter { index in
            glyphs.contains { NSIntersectionRange($0.range,page.ranges[index]).length > 0 }
        }.map { sourceKey(page.units[$0]) })
        return prose.filter { item in present.insert(sourceKey(page.units[item.id])).inserted }
    }

    // A complete explanatory clause can lead into an independently printed
    // formula. Keep mathematical fragments in the source PDF.
    private static func formulaLeadIn(_ row: ReadingUnit) -> String? {
        let printed = row.original.split(separator:":",maxSplits:1,omittingEmptySubsequences:false)
        let translated = row.translation.split(maxSplits:1,omittingEmptySubsequences:false) { $0 == "：" || $0 == ":" }
        guard printed.count == 2, translated.count == 2 else { return nil }
        let original = String(printed[0])
        let chinese = String(translated[0])
        let words = original.split(whereSeparator:\.isWhitespace).filter { $0.filter(\.isLetter).count >= 2 }
        guard (7...65).contains(words.count), original.count <= 500,
              chinese.range(of:#"\p{Han}{3}"#,options:.regularExpression) != nil,
              original.range(of:#"\b(?:(?:is|are|was|were|be)\s+(?:represented|defined|computed|expressed|calculated|written|constructed|obtained|denoted|estimated|derived|formulated|determined|given|shown|added)|we\s+(?:apply|define|compute|calculate|construct|obtain|use)|this\s+means|the\s+following\s+(?:equation|expression|formula)|as\s+follows)\b"#,
                             options:[.regularExpression,.caseInsensitive]) != nil else { return nil }
        let suffix = printed[1].trimmingCharacters(in:.whitespacesAndNewlines)
        let chineseSuffix = translated[1].trimmingCharacters(in:.whitespacesAndNewlines)
        if suffix.isEmpty && chineseSuffix.isEmpty { return row.translation }
        let equationOperator = #"[=∫∑⊕√⇒∇⊆×±≤≥¼∈]|\b/C\d{1,3}\b"#
        guard suffix.count <= 220, chineseSuffix.count <= 220,
              suffix.range(of:equationOperator,options:.regularExpression) != nil,
              chineseSuffix.range(of:equationOperator,options:.regularExpression) != nil,
              chineseSuffix.range(of:#"\p{Han}"#,options:.regularExpression) == nil,
              suffix.range(of:#"\b(?:fig(?:ure)?|table|scheme)\.?\s+\d"#,
                           options:[.regularExpression,.caseInsensitive]) == nil else { return nil }
        let colon = row.translation[row.translation.index(row.translation.startIndex,offsetBy:translated[0].count)]
        return chinese + String(colon)
    }

    private static func abstractWithoutFooter(_ row: ReadingUnit) -> String? {
        // Some first-page extracts append the publisher footer to the final abstract sentence.
        let footerPattern = #"(?<=[.!?])\s+(?=[\p{Latin} &-]{5,80}\s+\((?:19|20)\d{2}\)\s+\d{1,4}:\d{1,6}\s*;\s*https://doi\.org/10\.\d{4,9}/\S+\s*$)"#
        guard row.role == .abstract,
              let boundary = row.original.range(of:footerPattern,options:.regularExpression),
              row.original[..<boundary.lowerBound].count >= 50 else { return nil }
        let footer = row.original[boundary.upperBound...].trimmingCharacters(in:.whitespacesAndNewlines)
        let translated = row.translation.trimmingCharacters(in:.whitespacesAndNewlines)
        guard translated.hasSuffix(footer) else { return nil }
        let sentence = translated.dropLast(footer.count).trimmingCharacters(in:.whitespacesAndNewlines)
        guard let ending = sentence.last, "。！？".contains(ending), sentence.count >= 15 else { return nil }
        return sentence
    }

    private static func layoutQuote(_ source: String) -> String {
        // PDFKit omits certain publisher-specific glyphs that pypdf indexes by glyph name.
        // These substitutions are used only to locate the printed line.
        source.replacingOccurrences(of: #"/H(?:20849|20850|20851|20852|9262|9251|9261|9266|9258|9004|110060|11011|11003|11022|11021|33356)"#,
                                  with: "", options: .regularExpression)
    }

    // A raised citation can appear on its own line in the extracted text,
    // even though it touches a formula on the page. Keep all digits and offsets.
    private static func joinDetachedCitations(_ source: String, on page: PDFPage) -> String {
        let text = NSMutableString(string: source)
        guard let separators = try? NSRegularExpression(pattern: #"(?<=[0-9])[ \t]*[\n\r]+[ \t]*(?=[0-9])"#) else {
            return source
        }
        for match in separators.matches(in: source, range: NSRange(location: 0, length: text.length)) {
            let range = match.range
            let base = page.characterBounds(at: range.location - 1)
            let raised = page.characterBounds(at: NSMaxRange(range))
            let gap = raised.minX - base.maxX
            guard !base.isEmpty, !raised.isEmpty, gap >= -1.5, gap <= 5 else { continue }
            let isRaised = raised.height <= base.height * 0.95 && raised.midY >= base.midY + 0.8
            let following = text.substring(with: NSRange(location:NSMaxRange(range),
                length:min(9,text.length-NSMaxRange(range))))
            let splitsReference = range.location >= 2 &&
                text.substring(with:NSRange(location:range.location-2,length:2))
                    .range(of:#"^\p{L}[0-9]$"#,options:.regularExpression) != nil &&
                following.range(of:#"^[0-9]{1,3}[–−-][0-9]{1,3}\b"#,options:.regularExpression) != nil &&
                abs(raised.midY - base.midY) <= max(base.height,raised.height)
            guard isRaised || splitsReference else { continue }
            text.replaceCharacters(in: range, with: String(repeating: "\u{200b}", count: range.length))
        }
        return text as String
    }

    // PDFKit can split one printed line at a raised citation, a unit or punctuation.
    // Pair those runs before using their widths to typeset a sentence.
    private static func printedLines(_ selection: PDFSelection, on page: PDFPage) -> [CGRect] {
        var lines: [CGRect] = []
        for run in selection.selectionsByLine() {
            guard let text=run.string,!text.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty else{continue}
            let bounds=run.bounds(for:page)
            guard !bounds.isNull,bounds.width>0,bounds.height>0 else{continue}
            // A superscript can increase the first fragment's height enough
            // to overlap the following line, which returns to the column's left edge.
            if let last = lines.last, bounds.minX >= last.minX - 4, shareLine(last, bounds) {
                lines[lines.count - 1] = last.union(bounds)
            }
            else {lines.append(bounds)}
        }
        return lines
    }

    // PDFKit may omit a printed ligature and break the line around it.
    // A proved gap needs paper underneath, but does not change the typesetting slots.
    private static func confirmedLigatureGaps(_ selection:PDFSelection, on page:PDFPage, range:NSRange,
                                              source:NSString, quote:String) -> [CGRect] {
        let alphabet = CharacterSet(charactersIn:"\u{FB00}\u{FB01}\u{FB02}\u{FB03}\u{FB04}\u{FB05}\u{FB06}\u{e103}\u{e104}\u{e09d}")
        guard quote.rangeOfCharacter(from:alphabet) != nil else { return [] }
        let native = selection.selectionsByLine()
        let candidates: [(offset:Int,gap:CGRect)] = zip(native,native.dropFirst()).compactMap { first,second in
            let leftRange = first.range(at:0,on:page), rightRange = second.range(at:0,on:page)
            guard leftRange.location != NSNotFound, rightRange.location != NSNotFound,
                  NSMaxRange(leftRange) == rightRange.location else { return nil }
            let left = first.bounds(for:page), right = second.bounds(for:page)
            let gapWidth = right.minX-left.maxX
            guard !left.isEmpty, !right.isEmpty, abs(left.minY-right.minY) < 0.4,
                  abs(left.height-right.height) < 0.4, gapWidth > 0.84,
                  gapWidth <= min(11,left.height*1.3) else { return nil }
            let low = max(left.minY,right.minY), high = min(left.maxY,right.maxY)
            return (rightRange.location-range.location,CGRect(x:left.maxX,y:low,width:gapWidth,height:high-low))
        }
        guard !candidates.isEmpty else { return [] }
        let missing = PDFQuoteLocator.omittedLigatureOffsets(in:source.substring(with:range),quote:quote)
        return candidates.filter { missing.contains($0.offset) }.map(\.gap)
    }

    // Validate the original printed band before consulting its margins.
    // Allow an indented first line, but keep later lines in one narrow column.
    private static func supportsMarginSampling(_ rects:[CGRect], quote:String, in crop:CGRect) -> Bool {
        guard rects.count >= 2,
              rects.allSatisfy({ (6...10).contains($0.height) && $0.width >= 9 }),
              let left = rects.dropFirst().map(\.minX).min(),
              let right = rects.map(\.maxX).max(), right - left <= crop.width * 0.34,
              left - crop.minX <= crop.width * 0.13, right < crop.midX - crop.width * 0.02,
              rects.dropFirst().allSatisfy({ abs($0.minX-left) <= 2 }),
              rects[0].minX >= left-2,
              zip(rects,rects.dropFirst()).allSatisfy({ before,after in
                  (before.height * 0.9...before.height * 2.6).contains(before.midY-after.midY)
              }) else { return false }
        let words=quote.split(whereSeparator:\.isWhitespace)
        return words.count >= 7 && words.filter { $0.filter(\.isLetter).count >= 2 }.count * 4 >= words.count * 3
    }

    private static func shareLine(_ a:CGRect,_ b:CGRect) -> Bool {
        let gap=max(0,a.minX-b.maxX,b.minX-a.maxX)
        let vertical=min(a.maxY,b.maxY)-max(a.minY,b.minY)
        return vertical >= min(a.height,b.height)*0.55 && gap <= min(6,max(a.height,b.height)*0.68)
    }

    private static func printedCollision(_ a:CGRect,_ b:CGRect) -> Bool {
        let intersection=a.intersection(b)
        return intersection.width>1.5 && intersection.height>min(a.height,b.height)*0.55 &&
            abs(a.midY-b.midY)<max(a.height,b.height)*0.52
    }

    private static func inkFits(_ lines: [Line], crop: CGRect, avoiding occupied: [CGRect]) -> Bool {
        var placed: [CGRect] = []
        for line in lines {
            let ink = line.inkBounds
            guard !ink.isEmpty else { continue }
            guard crop.insetBy(dx: -0.15, dy: -0.15).contains(ink) else { return false }
            if occupied.contains(where: { inkCollision($0, ink) }) ||
                placed.contains(where: { inkCollision($0, ink) }) { return false }
            placed.append(ink)
        }
        return true
    }

    private static func inkCollision(_ a: CGRect, _ b: CGRect) -> Bool {
        let overlap = a.intersection(b)
        return overlap.width > 0.8 && overlap.height > 0.8
    }

    // A PDF can contain obscured revisions of the same text at different
    // coordinates. Confirm a candidate against visible printed words before
    // covering anything, and leave genuinely repeated text unresolved.
    private struct PrintedPageText {
        private struct Line {
            let text: VNRecognizedText
            let index: PDFQuoteLocator.PageIndex
            let bounds: CGRect
        }
        let crop: CGRect
        private let lines: [Line]

        init?(page: CGPDFPage, crop: CGRect, detailed: Bool) {
            guard !Task.isCancelled, crop.width > 0, crop.height > 0 else { return nil }
            let scale = min(2, 2000 / max(crop.width, crop.height))
            let width = Int((crop.width * scale).rounded(.up)), height = Int((crop.height * scale).rounded(.up))
            guard let bitmap = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8,
                bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
                bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { return nil }
            bitmap.setFillColor(CGColor(gray: 1, alpha: 1))
            bitmap.fill(CGRect(x: 0, y: 0, width: width, height: height))
            bitmap.scaleBy(x: CGFloat(width) / crop.width, y: CGFloat(height) / crop.height)
            bitmap.translateBy(x: -crop.minX, y: -crop.minY)
            bitmap.drawPDFPage(page)
            guard let image = bitmap.makeImage() else { return nil }
            let request = VNRecognizeTextRequest()
            request.recognitionLevel = detailed ? .accurate : .fast
            request.usesLanguageCorrection = false
            request.recognitionLanguages = ["en-US"]
            do { try VNImageRequestHandler(cgImage: image).perform([request]) }
            catch { return nil }
            self.crop = crop
            lines = (request.results ?? []).compactMap { observation in
                guard let value = observation.topCandidates(1).first, value.string.count >= 20 else { return nil }
                let b = observation.boundingBox
                let bounds = CGRect(x: crop.minX + b.minX * crop.width, y: crop.minY + b.minY * crop.height,
                                    width: b.width * crop.width, height: b.height * crop.height)
                return Line(text:value,index:PDFQuoteLocator.PageIndex(value.string,wordHyphens:true),bounds:bounds)
            }
        }

        func uniqueProseRects(for quote: String) -> [CGRect]? {
            let words = quote.split(whereSeparator: \.isWhitespace)
            guard (7...140).contains(words.count), words.filter({ $0.contains(where: \.isLetter) }).count > words.count / 2
            else { return nil }
            let prefix = words.prefix(2).joined(separator: " ")
            let candidates = lines.indices.filter { !lines[$0].index.ranges(of: prefix).isEmpty }
            guard (1...12).contains(candidates.count) else { return nil }
            var found: [CGRect]?
            for first in candidates {
                var sequence = [first]
                for _ in 0..<14 {
                    var text = ""
                    var ranges: [NSRange] = []
                    for index in sequence {
                        let row = lines[index].text.string
                        ranges.append(NSRange(location:text.utf16.count,length:row.utf16.count))
                        text += row + "\n"
                    }
                    let hits = PDFQuoteLocator.PageIndex(text, wordHyphens: true).ranges(of: quote)
                    if let hit = hits.first, NSIntersectionRange(hit, ranges[0]).length > 0 {
                        guard hits.count == 1, found == nil else { return nil }
                        var rects: [CGRect] = []
                        for (index, span) in zip(sequence, ranges) {
                            let overlap = NSIntersectionRange(hit, span)
                            guard overlap.length > 0 else { continue }
                            let row = lines[index].text
                            let local = NSRange(location:overlap.location-span.location,length:overlap.length)
                            guard let selected = Range(local, in: row.string),
                                  let box = try? row.boundingBox(for:selected) else { return nil }
                            let b = box.boundingBox
                            let bounds = CGRect(x:crop.minX+b.minX*crop.width,y:crop.minY+b.minY*crop.height,
                                                width:b.width*crop.width,height:b.height*crop.height)
                            guard bounds.width > 2, bounds.height > 2 else { return nil }
                            rects.append(bounds)
                        }
                        found = rects
                        break
                    }
                    guard let final = sequence.last else { break }
                    let tail = lines[final].bounds
                    let next = lines.indices.filter { index in
                        let bounds = lines[index].bounds
                        let drop = tail.midY - bounds.midY
                        let horizontal = min(tail.maxX,bounds.maxX)-max(tail.minX,bounds.minX)
                        return drop > tail.height * 0.55 && drop < tail.height * 2.2 &&
                            abs(bounds.minX-tail.minX) < crop.width * 0.075 &&
                            horizontal >= min(tail.width,bounds.width) * 0.75
                    }.max { lines[$0].bounds.midY < lines[$1].bounds.midY }
                    guard let next else { break }
                    sequence.append(next)
                }
            }
            return found
        }

        func uniqueVisibleRange(for quote: String, matches: [NSRange], on page: PDFPage) -> NSRange? {
            let words = quote.split(whereSeparator: \.isWhitespace)
            guard words.count >= 5, matches.count <= 20 else { return nil }
            let window = 5
            let candidates = matches.map { range in
                page.selection(for: range).map { ChinesePDFEdition.printedLines($0, on: page) } ?? []
            }
            func visibleCandidate(for fragment: String) -> Int? {
                var locations: [CGRect] = []
                for line in lines {
                    for hit in line.index.ranges(of: fragment) {
                        guard let range = Range(hit, in: line.text.string),
                            let box = try? line.text.boundingBox(for: range) else { continue }
                        let b = box.boundingBox
                        locations.append(CGRect(x: crop.minX + b.minX * crop.width,
                                                y: crop.minY + b.minY * crop.height,
                                                width: b.width * crop.width, height: b.height * crop.height))
                    }
                }
                guard locations.count == 1, let location = locations.first else { return nil }
                let containing = candidates.indices.filter { index in
                    candidates[index].contains { line in
                        abs(location.midY - line.midY) <= max(1.5, line.height * 0.26) &&
                            line.intersection(location).width >= location.width * 0.8
                    }
                }
                return containing.count == 1 ? containing.first : nil
            }
            if let match = visibleCandidate(for: quote) { return matches[match] }
            var supported = Set<Int>()
            var distinct = 0
            var usedThrough = 0
            for start in stride(from: 0, through: words.count - window, by: max(2, words.count / 16)) {
                let fragment = words[start..<start + window].joined(separator: " ")
                guard fragment.count >= 20, let candidate = visibleCandidate(for: fragment) else { continue }
                supported.insert(candidate)
                if start >= usedThrough {
                    usedThrough = start + window
                    distinct += 1
                }
                if supported.count > 1 { return nil }
            }
            guard distinct >= 2, let match = supported.first else { return nil }
            return matches[match]
        }
    }

    private static func fit(_ source: PDFInlineFormulaTypography.Layout, in rects: [CGRect], bold: [NSRange], scale: CGFloat,
                            at pointSize:CGFloat?=nil, useLineRoom:Bool=true) -> FittedLines? {
        let text = source.text.replacingOccurrences(of: #"[\r\n\t]"#, with: " ", options: .regularExpression)
        if text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return nil }
        let native = text as NSString
        let heights=rects.filter{$0.width>=5}.map(\.height).sorted()
        guard !heights.isEmpty else{return nil}
        let maxSize=min(26,heights[heights.count/2]*0.92)
        let minimum=min(4.8,maxSize)
        let fontKey=NSAttributedString.Key(kCTFontAttributeName as String)
        func layout(_ size: CGFloat, slots: [CGRect]? = nil) -> [Line]? {
            let styled = NSMutableAttributedString(string:text,attributes:[
                fontKey:CTFontCreateWithName("PingFangSC-Regular" as CFString,size,nil),
                NSAttributedString.Key(kCTForegroundColorAttributeName as String):CGColor(gray:0.08,alpha:1),
            ])
            if !bold.isEmpty {
                let emphasis=CTFontCreateWithName("PingFangSC-Semibold" as CFString,size,nil)
                for range in bold {styled.addAttribute(fontKey,value:emphasis,range:range)}
            }
            let scriptFont=CTFontCreateWithName("PingFangSC-Regular" as CFString,size*0.78,nil)
            let baselineKey=NSAttributedString.Key(kCTBaselineOffsetAttributeName as String)
            for mark in source.marks {
                let literal=(styled.string as NSString).substring(with:mark.range)
                let flattened=literal.precomposedStringWithCompatibilityMapping
                if flattened.utf16.count==mark.range.length, flattened != literal {
                    styled.replaceCharacters(in:mark.range,with:flattened)
                }
                styled.addAttribute(fontKey,value:scriptFont,range:mark.range)
                styled.addAttribute(baselineKey,value:size*(mark.script == .raised ? 0.30 : -0.17),range:mark.range)
            }
            let typesetter = CTTypesetterCreateWithAttributedString(styled)
            var lines: [Line] = [], start = 0
            for (index, rect) in rects.enumerated() {
                if start >= native.length {
                    lines.append(Line(original: rect, translated: nil))
                    continue
                }
                let slot=slots?[index] ?? rect
                let available=max(0,slot.width-0.55)
                var count=CTTypesetterSuggestLineBreak(typesetter,start,Double(available))
                if let boundary=source.tokens.filter({ $0.location>start && $0.location<start+count && NSMaxRange($0)>start+count }).map(\.location).min() {
                    count=boundary-start
                }
                guard count>0,available>=size*0.65 else {
                    lines.append(Line(original:rect,translated:nil))
                    continue
                }
                let line=CTTypesetterCreateLine(typesetter,CFRange(location:start,length:count))
                var ascent:CGFloat=0,descent:CGFloat=0
                let width=CTLineGetTypographicBounds(line,&ascent,&descent,nil)-CTLineGetTrailingWhitespaceWidth(line)
                let ink = slots == nil ? nil : CTLineGetBoundsWithOptions(line,.useGlyphPathBounds)
                let height=ink?.height ?? (ascent+descent)
                let tolerance:CGFloat = slots == nil ? 0.3 : 0.1
                guard width < slot.width - 0.1,height < slot.height+tolerance else {
                    lines.append(Line(original:rect,translated:nil))
                    continue
                }
                lines.append(Line(original:rect,translated:line,placement:slots?[index],inkCenter:ink?.midY))
                start += count
            }
            if start == native.length, lines.count == rects.count { return lines }
            return nil
        }
        if let pointSize {
            let placed = layout(pointSize) ?? (useLineRoom ? layout(pointSize,slots:roomBetweenLines(rects)) : nil)
            return placed.map { ($0,pointSize) }
        }
        for size in Array(stride(from:maxSize,to:minimum,by:-0.35))+[minimum] {
            guard let standard = layout(size) else { continue }
            if scale < 1, let scaled = layout(size * scale) { return (scaled,size * scale) }
            if scale > 1 {
                let slots = roomBetweenLines(rects)
                for larger in stride(from:min(30,size * scale),to:size,by:-0.2) {
                    if let fitted = layout(larger,slots:slots) { return (fitted,larger) }
                }
            }
            return (standard,size)
        }
        return nil
    }

    /// Grow only into the space between lines of the same translated passage.
    private static func roomBetweenLines(_ original: [CGRect]) -> [CGRect] {
        var slots=original
        for i in original.indices.dropLast() {
            let upper=original[i],lower=original[i+1]
            let gap=upper.minY-lower.maxY
            let overlap=min(upper.maxX,lower.maxX)-max(upper.minX,lower.minX)
            guard gap>0.3,gap<max(upper.height,lower.height),
                  overlap>min(upper.width,lower.width)*0.5 else {continue}
            let extensionHeight=min((gap-0.3)/2,min(upper.height,lower.height)*0.3)
            slots[i].origin.y-=extensionHeight
            slots[i].size.height+=extensionHeight
            slots[i+1].size.height+=extensionHeight
        }
        return slots
    }

    private struct PaperBackground {
        let context: CGContext
        let box: CGRect
        let space: CGColorSpace

        init?(page: CGPDFPage, box: CGRect) {
            guard let space = CGColorSpace(name: CGColorSpace.sRGB),
                  let ctx = CGContext(data: nil, width: Int(box.width.rounded(.up)),
                height: Int(box.height.rounded(.up)), bitsPerComponent: 8, bytesPerRow: 0,
                space: space, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { return nil }
            self.context = ctx
            self.box = box
            self.space = space
            ctx.setFillColor(CGColor(gray: 1, alpha: 1))
            ctx.fill(CGRect(origin: .zero, size: box.size))
            ctx.translateBy(x: -box.minX, y: -box.minY)
            ctx.drawPDFPage(page)
        }

        func color(inside rect: CGRect, samplingMargins:Bool = false) -> CGColor? {
            guard let pixels = context.data?.assumingMemoryBound(to: UInt8.self) else { return nil }
            let left = max(0, min(context.width - 1, Int((rect.minX - box.minX).rounded(.down))))
            let right = max(left, min(context.width - 1, Int((rect.maxX - box.minX).rounded(.up))))
            let bottom = max(0, min(context.height - 1, Int((rect.minY - box.minY).rounded(.down))))
            let top = max(bottom, min(context.height - 1, Int((rect.maxY - box.minY).rounded(.up))))
            var bright: [Int: Int] = [:]
            var total = 0
            for row in bottom...top {
                let scan = pixels + (context.height - 1 - row) * context.bytesPerRow
                for column in stride(from: left, through: right, by: max(1, (right - left) / 96)) {
                    let rgb = scan + column * 4
                    let red = Int(rgb[0]), green = Int(rgb[1]), blue = Int(rgb[2])
                    if min(red, green, blue) >= 166 {
                        bright[(red << 16) | (green << 8) | blue, default: 0] += 1
                    }
                    total += 1
                }
            }
            // Flat tinted abstract panels and white pages both have a dominant
            // paper color. Leave complex image backgrounds alone.
            guard let base = bright.max(by: { $0.value < $1.value }) else { return nil }
            if base.value * 20 < total * 9 {
                guard samplingMargins, (6...10).contains(rect.height), base.key == 0xffffff, base.value * 4 >= total,
                      whiteMargin(row:bottom-2,left:left,right:right,pixels:pixels),
                      whiteMargin(row:top+2,left:left,right:right,pixels:pixels)
                else { return nil }
            }
            let red = CGFloat((base.key >> 16) & 255) / 255
            let green = CGFloat((base.key >> 8) & 255) / 255
            let blue = CGFloat(base.key & 255) / 255
            return CGColor(colorSpace: space, components: [red, green, blue, 1])
        }

        private func whiteMargin(row:Int,left:Int,right:Int,pixels:UnsafeMutablePointer<UInt8>) -> Bool {
            guard (0..<context.height).contains(row) else { return false }
            let scan=pixels+(context.height-1-row)*context.bytesPerRow
            var count=0, clear=0
            for column in stride(from:left,through:right,by:max(1,(right-left)/96)) {
                let rgb=scan+column*4
                if rgb[0] == 255, rgb[1] == 255, rgb[2] == 255 { clear += 1 }
                count += 1
            }
            return clear * 10 >= count * 8
        }
    }
}

struct LiteratureTranslationFontControl: View {
    @AppStorage(ChinesePDFEdition.fontScaleKey) private var percent = 100

    var body: some View {
        Menu {
            ForEach(ChinesePDFEdition.fontSizes, id: \.self) { size in
                Button { percent = size } label: {
                    if size == percent { Label("\(size)%", systemImage: "checkmark") }
                    else { Text("\(size)%") }
                }
            }
        } label: {
            Image(systemName: "textformat.size").frame(width: 26, height: 28)
                .foregroundStyle(percent == 100 ? Ink.muted : Ink.accent)
        }
        .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
        .help(L("译文字号")).accessibilityLabel(L("译文字号")).accessibilityValue("\(percent)%")
        .accessibilityIdentifier("literature.reader.translation-font")
    }
}

@MainActor struct LiteratureChinesePDFReader: View {
    @AppStorage(ChinesePDFEdition.fontScaleKey) private var fontPercent = 100
    @EnvironmentObject private var model: WorkspaceModel
    let project: String
    let source: [String: Any]
    let page: Int
    let jump: LiteraturePDFPreview.Target?
    let locate: (LiteraturePDFPreview.Target) -> Void
    let writingSelection: (LiteratureWritingSelection?) -> Void
    @State private var exportStatus = ""
    @State private var exporting = false
    @State private var exportTask: Task<Void, Never>?

    private var path: String { source.string("path") }
    private var document: [String: Any] { source.object("document") }
    private var revision: String { source.string("indexRevision") }
    private var chapterPosition: LiteraturePDFPreview.Viewport? {
        guard let jump, let position=jump.scrollPosition else {return nil}
        return .init(page:jump.page,pageText:"",character:nil,
            pageFraction:position.pageFraction,viewportFraction:position.viewportFraction)
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 9) {
                if exporting { ProgressView().controlSize(.mini) }
                if !exportStatus.isEmpty {
                    Text(exportStatus).font(.caption).foregroundStyle(Ink.muted).lineLimit(2)
                }
                Spacer(minLength: 6)
                Button(L("导出中文 PDF…"), action: saveCopy).buttonStyle(.link)
                    .disabled(exporting || path.isEmpty)
            }.padding(.horizontal,12).padding(.vertical,7)
            LiteratureBilingualReader(project:project,document:document.string("id"),page:page,revision:revision,
                pageCount:document.int("pageCount"),viewport:chapterPosition,pdfPath:path,locate:locate,
                writingSelection:writingSelection,sha256:document.string("sha256"),translationOnly:true)
                .accessibilityIdentifier("literature.chinese-pdf")
        }.onDisappear { exportTask?.cancel() }
    }

    private func translation(_ page: Int, mayTranslate: Bool) async throws -> [String: Any] {
        var args: [String: Any] = ["projectId": project,"documentId":document.string("id"),"indexRevision":revision,"page":page]
        var response = try await model.call("literatureReadingPage",args,timeout:30)
        while response["complete"] as? Bool != true,mayTranslate,model.modelReady {
            try Task.checkCancellation()
            let previous = response.int("remainingUnits")
            args["translate"] = true
            response = try await model.call("literatureReadingPage",args,timeout:112)
            if response.int("remainingUnits")>=previous && response["complete"] as? Bool != true { break }
        }
        return response
    }

    private func saveCopy() {
        guard !exporting, !path.isEmpty else { return }
        let original = URL(fileURLWithPath:path)
        let mayTranslate = model.modelReady
        let size = fontPercent
        let count = document.int("pageCount")
        exporting = true
        exportStatus = ""
        exportTask = Task {
            defer { exporting = false }
            do {
                // Offline export can only use an existing translation. Verify
                // that at least one page can be placed before opening Save.
                // A connected export keeps the Save confirmation before any new model requests.
                let prepared = mayTranslate ? nil : try await prepareCopy(original, count: count, size: size, mayTranslate: false)
                try Task.checkCancellation()
                exportStatus = ""
                guard let file = await chooseDestination() else { return }
                try Task.checkCancellation()
                guard file.resolvingSymlinksInPath() != original.resolvingSymlinksInPath() else {
                    exportStatus = L("请选择另存路径")
                    return
                }
                let copy: (bytes: Data, changed: Int)
                if let prepared { copy = prepared }
                else { copy = try await prepareCopy(original, count: count, size: size, mayTranslate: true) }
                try Task.checkCancellation()
                try copy.bytes.write(to: file, options: .atomic)
                exportStatus = String(format: L("已导出 · %ld / %ld 页含译文"), copy.changed, count)
            } catch {
                if !Task.isCancelled { exportStatus = error.localizedDescription }
            }
        }
    }

    private func chooseDestination() async -> URL? {
        guard let window = NSApp.keyWindow else { return nil }
        let panel = NSSavePanel()
        panel.allowedContentTypes = [.pdf]
        let invalid = CharacterSet.controlCharacters.union(CharacterSet(charactersIn: "/:"))
        var name = document.string("title").components(separatedBy: invalid)
            .joined(separator: " ").trimmingCharacters(in: .whitespacesAndNewlines)
        while name.utf8.count > 215 { name.removeLast() }
        if name.isEmpty || name == "." || name == ".." { name = L("文献") }
        panel.nameFieldStringValue = "\(name) \(L("中文版")).pdf"
        return await withCheckedContinuation { continuation in
            panel.beginSheetModal(for: window) { response in
                continuation.resume(returning: response == .OK ? panel.url : nil)
            }
        }
    }

    private func prepareCopy(_ original: URL, count: Int, size: Int, mayTranslate: Bool) async throws -> (bytes: Data, changed: Int) {
        var pages: [Int: [ReadingUnit]] = [:]
        if count > 0 {
            for physical in 1...count {
                try Task.checkCancellation()
                exportStatus = "\(physical) / \(count)"
                let rows = try await translation(physical, mayTranslate: mayTranslate).objects("rows").map(ReadingUnit.init)
                if !rows.isEmpty { pages[physical] = rows }
            }
        }
        let cannotPlace = L("没有可排入中文版的译文。")
        guard !pages.isEmpty else {
            let message = mayTranslate ? cannotPlace : L("此文献没有可导出的已缓存译文。请连接模型后翻译。")
            throw NSError(domain: "NexoPDF", code: 1, userInfo: [NSLocalizedDescriptionKey: message])
        }
        return try await Task.detached(priority: .userInitiated) {
            guard let output = PDFDocument(url: original) else { throw CocoaError(.fileReadCorruptFile) }
            var changed = 0
            for (physical, rows) in pages.sorted(by: { $0.key < $1.key }) {
                let index = physical - 1
                guard let base = output.page(at: index),
                      let edited = ChinesePDFEdition.render(base, rows: rows, fontPercent: size),
                      let pagePDF = PDFDocument(data: edited.data)?.page(at: 0) else { continue }
                output.removePage(at: index)
                output.insert(pagePDF, at: index)
                changed += 1
            }
            guard changed > 0, let bytes = output.dataRepresentation() else {
                throw NSError(domain: "NexoPDF", code: 1, userInfo: [NSLocalizedDescriptionKey: cannotPlace])
            }
            return (bytes, changed)
        }.value
    }
}

