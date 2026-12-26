import AppKit
import PDFKit
import Combine

extension PDFView {
    // SwiftUI may report its entire host as visibleRect even when this PDF is
    // only one of the columns. Intersect the actual document clip as well.
    var paperViewport: CGRect {
        let frame = bounds.intersection(visibleRect)
        guard let clip=documentView?.enclosingScrollView?.contentView else{return frame}
        return frame.intersection(convert(clip.bounds,from:clip))
    }
}

/// Mirrors the physical reading position in both axes and at either pane's zoom.
@MainActor final class PDFReadingPair: ObservableObject {
    enum Side { case source, translation }

    private final class Pane {
        weak var view: PDFView?
        weak var clip: NSClipView?
        var observers: [NSObjectProtocol] = []
        var verticalElasticity: NSScrollView.Elasticity = .automatic
        var horizontalElasticity: NSScrollView.Elasticity = .automatic

        deinit {
            for observer in observers { NotificationCenter.default.removeObserver(observer) }
        }
    }

    private let source = Pane()
    private let translation = Pane()
    private var copying = false
    private var enabled = true

    func attach(_ view: PDFView, side: Side) {
        let pane = side == .source ? source : translation
        guard let scroll = view.documentView?.enclosingScrollView else {return}
        let clip = scroll.contentView
        guard pane.view !== view || pane.clip !== clip else {return}
        detach(side, view: pane.view)
        pane.view = view
        pane.clip = clip
        pane.verticalElasticity = scroll.verticalScrollElasticity
        pane.horizontalElasticity = scroll.horizontalScrollElasticity
        updateElasticity(pane)
        clip.postsBoundsChangedNotifications = true
        pane.observers = [
            NotificationCenter.default.addObserver(forName:NSView.boundsDidChangeNotification,
                object:clip,queue:.main) { [weak self] _ in
                    MainActor.assumeIsolated {self?.follow(side)}
                },
            NotificationCenter.default.addObserver(forName:.PDFViewScaleChanged,
                object:view,queue:.main) { [weak self] _ in
                    MainActor.assumeIsolated {self?.follow(side)}
                }
        ]
        align()
    }

    func detach(_ side: Side, view: PDFView?) {
        let pane = side == .source ? source : translation
        guard pane.view === view else { return }
        for observer in pane.observers {NotificationCenter.default.removeObserver(observer)}
        pane.observers.removeAll()
        pane.clip?.enclosingScrollView?.verticalScrollElasticity = pane.verticalElasticity
        pane.clip?.enclosingScrollView?.horizontalScrollElasticity = pane.horizontalElasticity
        pane.clip = nil
        pane.view = nil
    }

    func setEnabled(_ enabled: Bool) {
        guard self.enabled != enabled else {return}
        self.enabled = enabled
        for pane in [source,translation] {updateElasticity(pane)}
        if enabled {align()}
    }

    func align() {follow(.source)}

    private func updateElasticity(_ pane: Pane) {
        guard let scroll=pane.clip?.enclosingScrollView else {return}
        scroll.verticalScrollElasticity = enabled ? .none : pane.verticalElasticity
        scroll.horizontalScrollElasticity = enabled ? .none : pane.horizontalElasticity
    }

    private func follow(_ side: Side) {
        guard enabled,!copying else {return}
        let leader = side == .source ? source : translation
        let follower = side == .source ? translation : source
        guard let left = leader.view, let right = follower.view,
              let from = leader.clip, let to = follower.clip,
              let leftPDF = left.document, let rightPDF = right.document,
              leftPDF.documentURL == rightPDF.documentURL,
              leftPDF.pageCount == rightPDF.pageCount,
              from.isFlipped == to.isFlipped, let scroll = to.enclosingScrollView,
              from.bounds.width > 1, to.bounds.width > 1,
              from.bounds.height > 1, to.bounds.height > 1 else {return}
        copying = true
        defer {copying = false}
        if abs(right.scaleFactor-left.scaleFactor)>0.001 {
            right.scaleFactor = left.scaleFactor
        }
        let fromRect=from.documentRect,toRect=to.documentRect
        let offset = from.isFlipped ? from.bounds.minY-fromRect.minY : fromRect.maxY-from.bounds.maxY
        let y = to.isFlipped ? toRect.minY+offset : toRect.maxY-to.bounds.height-offset
        let x = toRect.minX + from.bounds.midX - fromRect.minX - to.bounds.width/2
        let origin = to.constrainBoundsRect(to.bounds.offsetBy(dx:x-to.bounds.minX,dy:y-to.bounds.minY)).origin
        if abs(origin.x-to.bounds.minX)>0.001 || abs(origin.y-to.bounds.minY)>0.001 {
            to.scroll(to:origin)
            scroll.reflectScrolledClipView(to)
        }
    }
}

private extension PDFPage {
    // PDFKit's characterBounds/characterIndex use a different index from PDFPage.string in some PDFs.
    // Selection ranges use the same UTF-16 offsets as the text index and the bilingual reader.
    func readingGlyph(at offset:Int, in text:NSString) -> CGRect? {
        guard offset >= 0, offset < text.length else { return nil }
        let range = text.rangeOfComposedCharacterSequence(at:offset)
        guard let selected = selection(for:range) else { return nil }
        let rect = selected.bounds(for:self)
        return rect.isNull || rect.isEmpty || !rect.width.isFinite || !rect.height.isFinite ? nil : rect
    }

    func readingCharacter(at point:CGPoint, in text:NSString) -> Int? {
        guard let word = selectionForWord(at:point), word.pages.count == 1, word.pages.first === self,
              word.bounds(for:self).insetBy(dx:-3,dy:-2).contains(point) else { return nil }
        var closest: (offset:Int, distance:CGFloat)?
        for part in 0..<word.numberOfTextRanges(on:self) {
            let range = word.range(at:part,on:self)
            guard range.location != NSNotFound, range.location >= 0, NSMaxRange(range) <= text.length else { continue }
            var offset = range.location
            while offset < NSMaxRange(range) {
                if let rect = readingGlyph(at:offset,in:text) {
                    if rect.contains(point) { return offset }
                    if rect.insetBy(dx:-3,dy:-2).contains(point) {
                        let distance = hypot(rect.midX-point.x,rect.midY-point.y)
                        if distance < (closest?.distance ?? .infinity) { closest = (offset,distance) }
                    }
                }
                offset = NSMaxRange(text.rangeOfComposedCharacterSequence(at:offset))
            }
        }
        return closest?.offset
    }
}

extension LiteraturePDFPreview {
    struct TranslationScroll: Equatable {
        var original: String
        var unitFraction: CGFloat
        var pageFraction: CGFloat
        var viewportFraction: CGFloat
        var windowPoint: CGPoint? = nil
    }

    struct Viewport: Equatable {
        let page: Int
        let pageText: String
        let character: Int?
        let pageFraction: CGFloat
        let viewportFraction: CGFloat
    }
}

/// Observes only the open bilingual PDF. A character on the physical reading line
/// identifies the column even when two passages share the same vertical position.
@MainActor final class PDFReadingViewportObserver {
    private weak var pdf: PDFView?
    private weak var clip: NSClipView?
    private weak var textPage: PDFPage?
    private var pageText = ""
    private var observer: NSObjectProtocol?
    private var pending: DispatchWorkItem?
    private var last: LiteraturePDFPreview.Viewport?
    private var translationDestination: NSPoint?
    private var columnFraction: CGFloat = 0.30
    private var refreshRequested = false
    private var size = NSSize.zero
    var publish: ((LiteraturePDFPreview.Viewport) -> Void)?
    var physicalOnly = false
    private var suspended = false

    func attach(to view: PDFView) {
        guard publish != nil, let next = view.documentView?.enclosingScrollView?.contentView else {
            if clip != nil { detach() }
            return
        }
        if clip !== next {
            detach()
            pdf = view
            clip = next
            next.postsBoundsChangedNotifications = true
            observer = NotificationCenter.default.addObserver(forName: NSView.boundsDidChangeNotification, object: next, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.schedule() }
            }
        }
        if size != next.bounds.size || last == nil {
            size = next.bounds.size
            schedule()
        }
    }

    func detach() {
        if let observer { NotificationCenter.default.removeObserver(observer) }
        pending?.cancel()
        observer = nil; pending = nil; clip = nil; pdf = nil
        textPage = nil; pageText = ""; last = nil; translationDestination = nil; size = .zero; suspended = false
        columnFraction = 0.30; refreshRequested = false
    }

    func rememberColumn(at x: CGFloat) {
        guard let bounds=pdf?.paperViewport, bounds.width>1 else { return }
        columnFraction=min(1,max(0,(x-bounds.minX)/bounds.width))
    }

    func refreshFromPDF() {
        refreshRequested = true
        schedule()
    }

    func preserveReadingSelection() {
        // Both panes already show the selected passage. A new PDF scroll origin resumes following.
        translationDestination = clip?.bounds.origin
    }

    func beginReflow() {
        suspended = true
    }

    func endReflow(keptSelection: Bool) {
        // Resizing changes the document's scroll coordinates even when the same
        // selected word stays on screen. Only a subsequent scroll should follow
        // the reading line into a different page.
        if keptSelection || translationDestination != nil { preserveReadingSelection() }
        suspended = false
        schedule()
    }

    func resumeFollowing() {
        translationDestination = nil
        schedule()
    }

    func schedule() {
        guard publish != nil, pending == nil, clip != nil else { return }
        let work = DispatchWorkItem { [weak self] in
            guard let self else { return }
            self.pending = nil
            self.update()
        }
        pending = work
        DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(32), execute: work)
    }

    private func update() {
        guard !suspended, let pdf, let clip, let document = pdf.document, let publish else { return }
        let held = translationDestination
        if !refreshRequested, held == clip.bounds.origin { return }
        translationDestination = nil
        let bounds = pdf.paperViewport
        guard bounds.width > 5, bounds.height > 5 else { return }
        let fraction: CGFloat = 0.24
        let y = pdf.isFlipped ? bounds.minY + bounds.height*fraction : bounds.maxY - bounds.height*fraction
        var x = bounds.minX + bounds.width*columnFraction
        if !refreshRequested, let window = pdf.window, window.isKeyWindow {
            let mouse = pdf.convert(window.mouseLocationOutsideOfEventStream, from: nil)
            if bounds.contains(mouse) { x = mouse.x; rememberColumn(at: x) }
        }
        guard let page = pdf.page(for: NSPoint(x: x, y: y), nearest: true) else { return }
        let number = document.index(for: page)
        guard (0..<document.pageCount).contains(number) else { return }
        let paper = pdf.convert(page.bounds(for: pdf.displayBox), from: page)
        let visible = bounds.intersection(paper)
        guard visible.width > 1, visible.height > 1, paper.height > 0 else { return }
        let point = NSPoint(x: min(max(x, visible.minX+1), visible.maxX-1),
                            y: min(max(y, visible.minY+1), visible.maxY-1))
        let progress = pdf.isFlipped ? (point.y-paper.minY)/paper.height : (paper.maxY-point.y)/paper.height
        let pointOnPage = pdf.convert(point, to: page)
        if !physicalOnly, textPage !== page { textPage = page; pageText = page.string ?? "" }
        // Keep probes within the local column. A figure or a large margin can have no text.
        var character: Int?
        if !pageText.isEmpty {
            let text = pageText as NSString
            outer: for dy: CGFloat in [0, 4, -4, 9, -9, 16, -16] {
                for dx: CGFloat in [0, -9, 9, -22, 22, -44, 44] {
                    let probe = CGPoint(x: pointOnPage.x+dx, y: pointOnPage.y+dy)
                    if let index = page.readingCharacter(at:probe,in:text) {
                        character = index
                        break outer
                    }
                }
            }
        }
        let value = LiteraturePDFPreview.Viewport(page: number+1, pageText: pageText, character: character,
            pageFraction: (min(1,max(0,progress))*240).rounded()/240, viewportFraction: fraction)
        if refreshRequested || held != nil || value != last {
            refreshRequested = false
            last = value
            publish(value)
        }
    }
}

/// PDFKit's continuous view can center on the next page when its width changes.
/// Keep a point on the actual page at the same place on screen during reflow.
@MainActor class LiteratureReadingPDFView: PDFView {
    private weak var indexedPage: PDFPage?
    private var index: PDFQuoteLocator.PageIndex?
    private var indexedUnit: String?
    private var unitRange: NSRange?
    private var pageText: NSString?
    private var lastLine: (characters: ClosedRange<Int>, bounds: CGRect)?

    private func readingLine(at offset: Int, glyph: CGRect, on page: PDFPage) -> CGRect {
        if let lastLine, lastLine.characters.contains(offset) { return lastLine.bounds }
        guard let pageText, offset < pageText.length else { return glyph }
        let printed = pageText.lineRange(for: NSRange(location:offset,length:1))
        let end = min(NSMaxRange(printed),pageText.length)
        var line = glyph, first = offset, last = offset
        for step in [-1,1] {
            var cursor = offset + step, previous = glyph
            while cursor >= printed.location, cursor < end {
                let code = pageText.character(at:cursor)
                if code == 10 || code == 13 { break }
                // PDFKit can infer a space across a column gutter. Compare the ink on either side.
                if code != 32 && code != 9 && code != 0xa0 {
                    guard let rect = page.readingGlyph(at:cursor,in:pageText) else { break }
                    let height = max(glyph.height, rect.height)
                    let gap = max(0,rect.minX-previous.maxX,previous.minX-rect.maxX)
                    guard abs(rect.midY-glyph.midY) < height*0.68+1, gap <= max(5,height) else { break }
                    line = line.union(rect); previous = rect
                    first = min(first,cursor); last = max(last,cursor)
                }
                cursor += step
            }
        }
        lastLine = (first...last,line)
        return line
    }

    private func translationGlyph(_ position: LiteraturePDFPreview.TranslationScroll, on page: PDFPage) -> (glyph:CGRect,line:CGRect)? {
        guard !position.original.isEmpty else { return nil }
        if indexedPage !== page {
            indexedPage = page
            let text = page.string
            index = text.map(PDFQuoteLocator.PageIndex.init)
            pageText = text as NSString?
            indexedUnit = nil; lastLine = nil
        }
        if indexedUnit != position.original {
            indexedUnit = position.original
            let matches = index?.ranges(of: position.original) ?? []
            unitRange = matches.count == 1 ? matches[0] : nil
        }
        guard let pageText, let range = unitRange, range.length > 0, NSMaxRange(range) <= pageText.length else { return nil }
        let center = range.location + Int((position.unitFraction.clampedFraction * CGFloat(range.length-1)).rounded())
        let crop = page.bounds(for:displayBox)
        // The estimated offset can land on an inferred PDF line break without a glyph.
        for distance in 0..<range.length {
            for offset in distance == 0 ? [center] : [center-distance, center+distance] {
                guard NSLocationInRange(offset, range) else { continue }
                if let scalar=UnicodeScalar(pageText.character(at:offset)),
                   CharacterSet.whitespacesAndNewlines.contains(scalar) { continue }
                guard let glyph = page.readingGlyph(at:offset,in:pageText) else { continue }
                let rect = glyph.intersection(crop)
                if !rect.isNull, !rect.isEmpty, rect.width.isFinite, rect.height.isFinite {
                    return (rect,readingLine(at:offset,glyph:rect,on:page))
                }
            }
        }
        return nil
    }

    /// A passive scroll must preserve both PDFKit's native selection and any citation highlight.
    func scrollTranslation(_ position: LiteraturePDFPreview.TranslationScroll, on page: PDFPage,
                           positionedAt: ((CGFloat) -> Void)? = nil) -> Bool {
        let visible = paperViewport
        guard page.document === document, visible.width > 1, visible.height > 1,
              let scroll = documentView?.enclosingScrollView else { return false }
        let paper = convert(page.bounds(for:displayBox), from:page)
        guard !paper.isEmpty, !paper.isNull, paper.height.isFinite else { return false }
        func y(fromTop fraction:CGFloat, in rect:CGRect) -> CGFloat {
            isFlipped ? rect.minY + fraction * rect.height : rect.maxY - fraction * rect.height
        }
        var desiredY = y(fromTop:position.viewportFraction.clampedFraction, in:visible)
        if window != nil, let point = position.windowPoint {
            let local = convert(point, from:nil)
            if (local.x < visible.minX || local.x > visible.maxX), (visible.minY...visible.maxY).contains(local.y) {
                desiredY = local.y
            }
        }
        var actual = CGPoint(x:visible.midX, y:y(fromTop:position.pageFraction.clampedFraction, in:paper))
        var desiredX = actual.x
        let anchor = translationGlyph(position, on:page)
        if let anchor {
            let rect = convert(anchor.glyph, from:page)
            let line = convert(anchor.line, from:page)
            actual = CGPoint(x:rect.midX, y:rect.midY)
            desiredX = actual.x
            if line.width <= visible.width {
                let inset = min(10,(visible.width-line.width)/2)
                if line.minX < visible.minX-0.5 { desiredX += visible.minX-line.minX+inset }
                else if line.maxX > visible.maxX+0.5 { desiredX -= line.maxX-visible.maxX+inset }
            } else {
                let context = min(100,visible.width*0.22)
                if max(line.minX,rect.minX-context) < visible.minX-0.5 ||
                    min(line.maxX,rect.maxX+context) > visible.maxX+0.5 {
                    let left = min(max(line.minX,actual.x-visible.width/2),line.maxX-visible.width)
                    desiredX += visible.minX-left
                }
            }
        }
        let clip = scroll.contentView
        let from = clip.convert(actual, from:self)
        let to = clip.convert(CGPoint(x:desiredX,y:desiredY), from:self)
        let origin = clip.constrainBoundsRect(clip.bounds.offsetBy(dx:from.x-to.x,dy:from.y-to.y)).origin
        if origin != clip.bounds.origin {
            clip.scroll(to: origin)
            scroll.reflectScrolledClipView(clip)
        }
        if let anchor { positionedAt?(convert(anchor.glyph,from:page).midX) }
        return true
    }

    private struct Place {
        let page: PDFPage
        let point: CGPoint
        let fraction: CGPoint
        let selectedLine: PDFSelection?
    }
    private var place: Place?
    private var settling: DispatchWorkItem?
    private(set) var isKeepingPosition = false
    var reflowChanged: ((Bool) -> Void)?

    override func setFrameSize(_ newSize: NSSize) {
        let reflow = abs(newSize.width-frame.width)>0.5 && newSize.width>1 && frame.width>1
        if reflow, place == nil { capturePlace() }
        super.setFrameSize(newSize)
        if reflow, place != nil {
            settling?.cancel()
            DispatchQueue.main.async { [weak self] in self?.restorePlace() }
            let settled = DispatchWorkItem { [weak self] in
                self?.restorePlace(ensureSelectedLine:true)
                self?.finishReflow()
            }
            settling=settled
            DispatchQueue.main.asyncAfter(deadline:.now() + .milliseconds(72),execute:settled)
        }
    }

    override func scrollWheel(with event:NSEvent) {
        if isKeepingPosition {finishReflow()}
        super.scrollWheel(with:event)
    }

    func finishReflow() {
        settling?.cancel();settling=nil;place=nil
        if isKeepingPosition {isKeepingPosition=false;reflowChanged?(false)}
    }

    private func visibleSelection(in visible:CGRect)->(page:PDFPage,point:CGPoint,line:PDFSelection)? {
        let selected=[currentSelection].compactMap{$0}+(highlightedSelections ?? [])
        for selection in selected {
            for line in selection.selectionsByLine() {
                guard let page=line.pages.first,page.document===document else{continue}
                let rect=convert(line.bounds(for:page),from:page).intersection(visible)
                if !rect.isNull,rect.width>1,rect.height>1 {return (page,CGPoint(x:rect.midX,y:rect.midY),line)}
            }
        }
        return nil
    }

    var visibleReadingPage:PDFPage? {
        let visible=paperViewport
        guard visible.width>1,visible.height>1 else{return currentPage}
        if let selection=visibleSelection(in:visible){return selection.page}
        let y=isFlipped ? visible.minY+visible.height*0.24 : visible.maxY-visible.height*0.24
        return page(for:CGPoint(x:visible.midX,y:y),nearest:true) ?? currentPage
    }

    var hasVisibleReadingSelection:Bool { visibleSelection(in:paperViewport) != nil }

    private func capturePlace() {
        let visible=paperViewport
        guard visible.width>1,visible.height>1,document != nil else{return}
        let y=isFlipped ? visible.minY+visible.height*0.24 : visible.maxY-visible.height*0.24
        let line=CGPoint(x:visible.minX+visible.width*0.35,y:y)
        // A SwiftUI ancestor can already clip part of the old horizontal extent
        // before PDFKit receives its new width. Keep a previously visible line.
        let previousWidth=CGRect(x:bounds.minX,y:visible.minY,width:bounds.width,height:visible.height)
        let selection=visibleSelection(in:visible) ?? visibleSelection(in:previousWidth)
        guard let page=selection?.page ?? self.page(for:line,nearest:true) else{return}
        let point=selection?.point ?? line
        place=Place(page:page,point:convert(point,to:page),
                    fraction:CGPoint(x:min(1,max(0,(point.x-visible.minX)/visible.width)),y:(point.y-visible.minY)/visible.height),
                    selectedLine:selection?.line)
        isKeepingPosition=true;reflowChanged?(true)
    }

    private func restorePlace(ensureSelectedLine:Bool=false) {
        guard let place,place.page.document===document,
              let scroll=documentView?.enclosingScrollView else{return}
        layoutSubtreeIfNeeded()
        let clip=scroll.contentView,visible=paperViewport
        guard visible.width>1,visible.height>1 else{return}
        let actual=clip.convert(convert(place.point,from:place.page),from:self)
        let wanted=clip.convert(CGPoint(x:visible.minX+visible.width*place.fraction.x,
                                       y:visible.minY+visible.height*place.fraction.y),from:self)
        let proposed=clip.bounds.offsetBy(dx:actual.x-wanted.x,dy:actual.y-wanted.y)
        let origin=clip.constrainBoundsRect(proposed).origin
        if abs(clip.bounds.minX-origin.x)>0.5 || abs(clip.bounds.minY-origin.y)>0.5 {
            clip.scroll(to:origin);scroll.reflectScrolledClipView(clip)
        }
        if ensureSelectedLine,let line=place.selectedLine,let documentView {
            let glyph=convert(line.bounds(for:place.page),from:place.page)
            let inside=glyph.intersection(paperViewport)
            if inside.isNull || inside.width+1<min(glyph.width,paperViewport.width)
                || inside.height+1<min(glyph.height,paperViewport.height) {
                let target=documentView.convert(glyph,from:self).insetBy(dx:-6,dy:-4)
                documentView.scrollToVisible(target)
                if !paperViewport.contains(convert(line.bounds(for:place.page),from:place.page)) {
                    go(to:line)
                }
            }
        }
    }
}

private extension CGFloat {
    var clampedFraction: CGFloat { isFinite ? Swift.min(1,Swift.max(0,self)) : 0 }
}
