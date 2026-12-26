import AppKit
import SwiftUI

struct ReadingUnit: Equatable {
    struct Term: Equatable { let en:String; let zh:String }
    enum Role:String {
        case title, byline, heading, abstract, body, caption, note, figureLabels

        var attributes:[NSAttributedString.Key:Any] {
            let style = NSMutableParagraphStyle()
            style.lineBreakMode = .byWordWrapping
            style.lineBreakStrategy = .standard
            style.lineSpacing = 4
            style.paragraphSpacing = 12
            let font: NSFont
            let color: NSColor
            let bodySize = max(14, NSFont.preferredFont(forTextStyle: .body).pointSize)
            switch self {
            case .title:
                font = .systemFont(ofSize: bodySize + 7, weight: .semibold)
                color = .labelColor
                style.lineSpacing = 2
                style.paragraphSpacing = 8
            case .heading:
                font = .systemFont(ofSize: bodySize + 2, weight: .semibold)
                color = .labelColor
                style.paragraphSpacingBefore = 10
                style.paragraphSpacing = 5
            case .byline, .note, .figureLabels:
                font = .systemFont(ofSize: bodySize - 2)
                color = .secondaryLabelColor
                style.lineSpacing = 2
                style.paragraphSpacing = 8
            case .caption:
                font = .systemFont(ofSize: bodySize - 1)
                color = .secondaryLabelColor
                style.lineSpacing = 3
                style.headIndent = 8
                style.firstLineHeadIndent = 8
            case .abstract:
                font = .systemFont(ofSize: bodySize + 0.5)
                color = .labelColor
            case .body:
                font = .systemFont(ofSize: bodySize)
                color = .labelColor
            }
            return [.font:font,.foregroundColor:color,.paragraphStyle:style]
        }
    }
    let id:String, original:String, translation:String
    let role:Role
    let paragraph:Bool
    let terms:[Term]
    init(_ value:[String:Any]) {
        id=value.string("id");original=value.string("original");translation=value.string("translation")
        role=Role(rawValue:value.string("role")) ?? .body
        paragraph=value["paragraph"] as? Bool == true
        terms=value.objects("terms").map{Term(en:$0.string("en"),zh:$0.string("zh"))}
    }

    func uniqueTranslation(_ quote:String) -> NSRange? {
        let text=translation as NSString
        let range=text.range(of:quote,options:.literal)
        return range.length>0 && range==text.range(of:quote,options:[.literal,.backwards]) ? range : nil
    }

    // Numbers with units, formulae and names often survive translation verbatim.
    // A substring inside a longer number or chemical identifier is not a match.
    func sharedLiteral(_ selected:String) -> String? {
        let value=selected.split(whereSeparator:{$0.isWhitespace}).joined(separator:" ")
        guard !value.isEmpty, value.rangeOfCharacter(from:.alphanumerics) != nil else{return nil}
        let token=NSRegularExpression.escapedPattern(for:value)
        let atom=#"[\p{Latin}0-9_]"#
        let start=value.first?.isNumber == true ? #"(?<![0-9][.,])"#: ""
        let end=value.last?.isNumber == true ? #"(?![.,][0-9])"#: ""
        guard let pattern=try? NSRegularExpression(pattern:"(?<!"+atom+")"+start+token+end+"(?!"+atom+")") else{return nil}
        for text in [original,translation] {
            if pattern.numberOfMatches(in:text,range:NSRange(location:0,length:text.utf16.count)) != 1 {return nil}
        }
        return value
    }
}

/// All ranges in the translated text use NSTextView's UTF-16 coordinates.
struct TranslatedPage: Equatable {
    let units:[ReadingUnit]
    let text:String
    let ranges:[NSRange]

    init(_ rows:[ReadingUnit] = []) {
        let units=rows.filter{$0.role != .figureLabels}
        self.units=units
        var value="", ranges:[NSRange]=[], offset=0
        for (index,unit) in units.enumerated() {
            if index>0 && (unit.paragraph || unit.role != units[index-1].role || unit.role == .heading) {value += "\n";offset += 1}
            let length=unit.translation.utf16.count
            ranges.append(NSRange(location:offset,length:length))
            value += unit.translation; offset += length
        }
        self.text=value;self.ranges=ranges
    }
    func styledText()->NSAttributedString {
        let value=NSMutableAttributedString(string:text,attributes:ReadingUnit.Role.body.attributes)
        for (index,unit) in units.enumerated() {
            let start=ranges[index].location
            let end=index+1 < units.count ? ranges[index+1].location : value.length
            value.addAttributes(unit.role.attributes,range:NSRange(location:start,length:end-start))
        }
        return value
    }
    func highlight(_ fragment:String, in index:Int) -> NSRange {
        let zh=units[index].translation as NSString
        let first=zh.range(of:fragment)
        if !fragment.isEmpty, first.location != NSNotFound, first==zh.range(of:fragment,options:.backwards) {
            return NSRange(location:ranges[index].location+first.location,length:first.length)
        }
        return ranges[index]
    }
    func sourceFragments(for range:NSRange)->[LiteraturePDFPreview.Target.Fragment] {
        var result:[LiteraturePDFPreview.Target.Fragment]=[]
        for i in indices(for:range) {
            let unit=units[i]
            let selected=NSIntersectionRange(ranges[i],range)
            if selected==ranges[i] {
                result.append(.init(quote:unit.original,context:unit.original))
            } else {
                for term in unit.terms {
                    let matched=highlight(term.zh,in:i)
                    if matched != ranges[i],NSIntersectionRange(matched,selected)==matched {
                        result.append(.init(quote:term.en,context:unit.original))
                    }
                }
            }
        }
        return result
    }
    func indices(for range:NSRange) -> [Int] {
        ranges.indices.filter { NSIntersectionRange(ranges[$0],range).length>0 }
    }
    struct SourceHit {
        let unit:Int
        let range:NSRange
    }

    func originals(for selected:LiteraturePDFPreview.Selection) -> [Int] {
        sourceHits(for:selected).map(\.unit)
    }

    func sourceHits(for selected:LiteraturePDFPreview.Selection) -> [SourceHit] {
        guard let range=selected.range else {return []}
        let index=PDFQuoteLocator.PageIndex(selected.pageText)
        let selectedRanges=selected.physicalRanges
        func hit(_ unit:Int, _ span:NSRange)->SourceHit? {
            selectedRanges.contains(where:{NSIntersectionRange(span,$0).length>0}) ? SourceHit(unit:unit,range:span) : nil
        }
        let sentences:[SourceHit]=units.indices.compactMap { i in
            let matches=index.ranges(of:units[i].original)
            if matches.count==1 {return hit(i,matches[0])}
            guard matches.count>1 else{return nil}
            if units[i].role == .heading,
               let heading=PDFQuoteLocator.standaloneHeading(units[i].original,in:selected.pageText as NSString,matches:matches) {
                return hit(i,heading)
            }
            // Disambiguate identical sentences only if adjacent source text also matches.
            let before=i>0 ? units[i-1].original+" " : ""
            let after=i+1<units.count ? " "+units[i+1].original : ""
            for (context,first) in [(before+units[i].original,false),(units[i].original+after,true)] {
                let windows=index.ranges(of:context)
                if windows.count==1 {
                    let candidates=matches.filter{NSIntersectionRange(windows[0],$0)==$0}
                    if let match=first ? candidates.first : candidates.last {return hit(i,match)}
                }
            }
            return nil
        }
        if !sentences.isEmpty {return sentences}

        // A header or column break can interrupt an otherwise valid source sentence.
        // In that case use only an aligned term that uniquely identifies this exact
        // PDF selection and a single translated unit.
        guard selected.text.utf16.count<=180,selected.text.contains(where: { $0.isLetter }),
              let span=Range(range,in:selected.pageText) else{return []}
        let glyphs=selected.pageText[span].trimmingCharacters(in:.whitespacesAndNewlines)
        guard !glyphs.isEmpty,let physical=selected.pageText.range(of:glyphs,options:.literal,range:span) else{return []}
        func alphanumeric(_ character:Character?) -> Bool {
            guard let character else{return false}
            return character.isLetter || character.isNumber
        }
        if alphanumeric(glyphs.first) && alphanumeric(selected.pageText[..<physical.lowerBound].last) {return []}
        if alphanumeric(glyphs.last) && alphanumeric(selected.pageText[physical.upperBound...].first) {return []}
        let expected=NSRange(physical,in:selected.pageText)
        var owners=[Int]()
        for i in units.indices {
            let unit=units[i]
            if unit.terms.contains(where:{ term in
                PDFQuoteLocator.sameReaderText(term.en,selected.text) &&
                    index.ranges(of:term.en)==[expected] &&
                    PDFQuoteLocator.PageIndex(unit.original).ranges(of:term.en).count==1
            }) {owners.append(i)}
        }
        return owners.count==1 ? [SourceHit(unit:owners[0],range:expected)] : []
    }
    /// A partial boundary sentence contributes its confirmed bilingual terms.
    /// Only fully covered sentences contribute the entire translated sentence.
    func multiSentenceHighlights(for selected:LiteraturePDFPreview.Selection,hits:[SourceHit])->[NSRange] {
        let page=selected.pageText as NSString
        var marks:[NSRange]=[]
        for hit in hits {
            if selected.covers(hit.range) {
                marks.append(ranges[hit.unit]);continue
            }
            let source=PDFQuoteLocator.PageIndex(page.substring(with:hit.range))
            for term in units[hit.unit].terms {
                let found=source.ranges(of:term.en)
                guard found.count==1 else{continue}
                let physical=NSRange(location:found[0].location+hit.range.location,length:found[0].length)
                let translated=highlight(term.zh,in:hit.unit)
                guard translated != ranges[hit.unit],selected.covers(physical) else{continue}
                marks.append(translated)
            }
        }
        return marks.sorted{$0.location<$1.location}
    }

}

private struct TranslationWindow: Equatable {
    struct Portion: Equatable {
        let page: Int
        let units: Range<Int>
        let text: NSRange
    }

    let translation: TranslatedPage
    let portions: [Portion]

    init(_ pages: [Int: TranslatedPage]) {
        var units: [ReadingUnit] = [], indices: [(Int, Range<Int>)] = []
        for (page, value) in pages.sorted(by: { $0.key < $1.key }) where !value.units.isEmpty {
            if pages.count > 1, !units.isEmpty {
                units.append(.init(["id":"page-\(page)","role":"note","paragraph":true,
                                    "translation":"—  \(page)  —"]))
            }
            let start=units.count
            units.append(contentsOf:value.units)
            indices.append((page, start..<units.count))
        }
        let view=TranslatedPage(units)
        translation=view
        portions=indices.map { page, units in
            let first=view.ranges[units.lowerBound], last=view.ranges[units.upperBound-1]
            return Portion(page:page,units:units,text:NSUnionRange(first,last))
        }
    }

    func portion(at character:Int) -> Portion? {
        portions.first { NSMaxRange($0.text)>character } ?? portions.last
    }

    func portion(for page:Int) -> Portion? { portions.first { $0.page==page } }
}

struct SelectableTranslation: NSViewRepresentable {
    fileprivate let window:TranslationWindow
    let highlight:[NSRange]
    var readingLine: LiteraturePDFPreview.Selection.ReadingLine? = nil
    var viewport:LiteraturePDFPreview.Viewport?=nil
    var onScroll: ((Int,LiteraturePDFPreview.TranslationScroll) -> Void)? = nil
    var didScroll: () -> Void = {}
    var turnPage: ((Int) -> Bool)? = nil
    struct PageEntry: Equatable { let page: Int; let fromBelow: Bool; let id = UUID() }
    var entry: PageEntry? = nil
    let changed:(Int,NSRange)->Void

    final class ScrollView: NSScrollView {
        var moved: (() -> Void)?
        var turn: ((Int) -> Bool)?
        private var lastBounds: CGRect?
        private var lastEdge = 0
        private var lastWheelTime: TimeInterval = 0

        override func reflectScrolledClipView(_ clip: NSClipView) {
            super.reflectScrolledClipView(clip)
            let old = lastBounds
            lastBounds = clip.bounds
            guard let old, old.size == clip.bounds.size, abs(old.minY - clip.bounds.minY) > 0.01 else { return }
            moved?()
        }

        override func scrollWheel(with event: NSEvent) {
            let delta = event.scrollingDeltaY
            guard delta != 0, abs(delta) >= abs(event.scrollingDeltaX),
                  let documentView else {
                super.scrollWheel(with: event); return
            }
            let direction = delta < 0 ? 1 : -1
            let clip = contentView
            let limit = max(0, documentView.bounds.height - clip.bounds.height)
            let atEdge = direction > 0 ? clip.bounds.minY >= limit - 0.5 : clip.bounds.minY <= 0.5
            if event.phase.contains(.began) || event.timestamp - lastWheelTime > 0.35 || direction != lastEdge {
                lastEdge = 0
            }
            lastWheelTime = event.timestamp
            if atEdge {
                if lastEdge == 0, event.momentumPhase.isEmpty, turn?(direction) == true { lastEdge = direction }
                return
            }
            lastEdge = 0
            let distance = event.hasPreciseScrollingDeltas ? delta : delta * max(12, verticalLineScroll)
            let target = clip.bounds.offsetBy(dx:0, dy:-distance)
            let origin = clip.constrainBoundsRect(target).origin
            guard origin != clip.bounds.origin else {return}
            clip.scroll(to:origin)
            reflectScrolledClipView(clip)
            moved?()
        }
    }
    final class TextView:NSTextView {
        var picked:((NSRange)->Void)?
        override func setFrameSize(_ newSize: NSSize) {
            super.setFrameSize(newSize)
            // Keep the measure comfortable when the reader reflows into a wide single column.
            let margin = max(12, min(24, newSize.width * 0.045), (newSize.width - 540) / 2)
            if abs(textContainerInset.width - margin) > 0.5 {
                textContainerInset = NSSize(width: margin, height: 14)
            }
        }
        override func mouseUp(with event:NSEvent) {
            super.mouseUp(with:event)
            if selectedRange().length==0, !string.isEmpty {
                let i=characterIndexForInsertion(at:convert(event.locationInWindow,from:nil))
                if i<string.utf16.count {picked?(NSRange(location:i,length:0))}
            }
        }
    }
    final class Coordinator:NSObject,NSTextViewDelegate {
        var parent:SelectableTranslation
        var updating=false
        fileprivate var rendered:TranslationWindow?
        var mark:[NSRange]=[]
        var alignedLine: LiteraturePDFPreview.Selection.ReadingLine?
        private var source:String?
        private var spans:[(index:Int,range:NSRange)]=[]
        var followed:LiteraturePDFPreview.Viewport?
        var appliedEntry: UUID?
        private var pendingScroll: DispatchWorkItem?
        init(_ parent:SelectableTranslation) {self.parent=parent}
        func cancelScroll() { pendingScroll?.cancel(); pendingScroll=nil }
        func resetPositions(){cancelScroll();source=nil;spans.removeAll(keepingCapacity:true);followed=nil}

        func pick(_ range:NSRange) {
            guard let portion=parent.window.portion(at:range.location) else{return}
            if range.length==0 {
                if NSLocationInRange(range.location,portion.text) {
                    parent.changed(portion.page,NSRange(location:range.location-portion.text.location,length:0))
                }
                return
            }
            let overlap=NSIntersectionRange(range,portion.text)
            if overlap.length>0 {
                parent.changed(portion.page,NSRange(location:overlap.location-portion.text.location,length:overlap.length))
            }
        }

        private func layoutRect(_ position:Int,in view:NSTextView)->CGRect? {
            guard let layout=view.layoutManager,let container=view.textContainer else{return nil}
            layout.ensureLayout(for:container)
            guard position>=0,position<view.string.utf16.count,layout.numberOfGlyphs>0 else{return nil}
            let glyph=layout.glyphIndexForCharacter(at:position)
            var rect=layout.lineFragmentUsedRect(forGlyphAt:glyph,effectiveRange:nil)
            rect.origin.y+=view.textContainerOrigin.y
            return rect
        }

        fileprivate func pageRect(_ portion:TranslationWindow.Portion,in view:NSTextView)->CGRect? {
            guard let first=layoutRect(portion.text.location,in:view),
                  let last=layoutRect(NSMaxRange(portion.text)-1,in:view) else{return nil}
            return first.union(last)
        }

        struct ReadingPosition {
            let page: Int
            let offset: Int
            let screenY: CGFloat
        }

        func position(in view:NSTextView,scroll:NSScrollView)->ReadingPosition? {
            let clip=scroll.contentView
            let y=clip.bounds.minY+clip.bounds.height*0.24
            guard let rendered,let layout=view.layoutManager,let container=view.textContainer,layout.numberOfGlyphs>0 else{return nil}
            let glyph=layout.glyphIndex(for:CGPoint(x:1,y:max(0,y-view.textContainerOrigin.y)),in:container)
            let offset=layout.characterIndexForGlyph(at:min(glyph,layout.numberOfGlyphs-1))
            guard let part=rendered.portion(at:offset),let line=layoutRect(offset,in:view) else{return nil}
            return ReadingPosition(page:part.page,offset:max(0,offset-part.text.location),screenY:line.midY-clip.bounds.minY)
        }

        func restore(_ anchor:ReadingPosition,in view:NSTextView,scroll:NSScrollView) {
            guard let part=parent.window.portion(for:anchor.page) else{return}
            if let line=layoutRect(part.text.location+min(anchor.offset,part.text.length-1),in:view) {
                place(line.midY-anchor.screenY,in:scroll)
            }
        }

        func place(_ y:CGFloat,in scroll:NSScrollView) {
            let clip=scroll.contentView
            let next=clip.constrainBoundsRect(clip.bounds.offsetBy(dx:0,dy:y-clip.bounds.minY)).origin
            if next != clip.bounds.origin {
                clip.scroll(to:next);scroll.reflectScrolledClipView(clip)
            }
        }

        func userScrolled(_ scroll: ScrollView) {
            guard !updating else {return}
            parent.didScroll()
            guard parent.onScroll != nil, pendingScroll == nil else { return }
            let work = DispatchWorkItem { [weak self, weak scroll] in
                guard let self else { return }
                self.pendingScroll=nil
                guard let scroll, let send=self.parent.onScroll,
                      let view=scroll.documentView as? NSTextView, let layout=view.layoutManager,
                      let container=view.textContainer, !self.parent.window.translation.text.isEmpty else { return }
                let clip=scroll.contentView
                guard clip.bounds.height > 0 else { return }
                let fraction: CGFloat=0.24
                let point=CGPoint(x:clip.bounds.midX, y:clip.bounds.minY + clip.bounds.height*fraction)
                let textY=view.convert(point, from:clip).y - view.textContainerOrigin.y
                layout.ensureLayout(for:container)
                guard layout.numberOfGlyphs > 0 else { return }
                let glyph=layout.glyphIndex(for:CGPoint(x:1, y:max(0,textY)), in:container)
                let character=layout.characterIndexForGlyph(at:min(glyph,layout.numberOfGlyphs-1))
                let translated=self.parent.window.translation
                guard let portion=self.parent.window.portion(at:character),let bounds=self.pageRect(portion,in:view),
                      let i=portion.units.first(where:{ NSMaxRange(translated.ranges[$0])>character }) ?? portion.units.last else {return}
                let range=translated.ranges[i]
                let inside=CGFloat(character-range.location)/CGFloat(max(1,range.length-1))
                let pageFraction=(textY+view.textContainerOrigin.y-bounds.minY)/max(1,bounds.height)
                send(portion.page,.init(original:translated.units[i].original,unitFraction:min(1,max(0,inside)),
                           pageFraction:min(1,max(0,pageFraction)),viewportFraction:fraction,
                           windowPoint:clip.convert(point,to:nil)))
            }
            pendingScroll=work
            DispatchQueue.main.asyncAfter(deadline:.now() + .milliseconds(16),execute:work)
        }

        func follow(_ position:LiteraturePDFPreview.Viewport, in view:NSTextView, scroll:NSScrollView) {
            guard followed != position,let layout=view.layoutManager,let container=view.textContainer else{return}
            guard let portion=parent.window.portion(for:position.page),let bounds=pageRect(portion,in:view) else{return}
            let oldPage=followed?.page
            followed=position
            let page=parent.window.translation
            if source != position.pageText || oldPage != position.page {
                source=position.pageText
                let index=PDFQuoteLocator.PageIndex(position.pageText)
                spans=portion.units.compactMap { i in
                    let matches=index.ranges(of:page.units[i].original)
                    guard matches.count==1 else{return nil}
                    return (i,matches[0])
                }
            }
            let clip=scroll.contentView
            guard !page.text.isEmpty,clip.bounds.height>0 else{return}
            layout.ensureLayout(for:container)
            let maximum=max(0,view.bounds.height-clip.bounds.height)
            var y=bounds.minY+max(0,bounds.height-clip.bounds.height)*position.pageFraction-view.textContainerOrigin.y
            if let character=position.character {
                func distance(_ range:NSRange)->Int {
                    max(0,range.location-character,character-NSMaxRange(range)+1)
                }
                if let nearest=spans.min(by:{distance($0.range)<distance($1.range)}),distance(nearest.range)<=100 {
                    let within=CGFloat(character-nearest.range.location)/CGFloat(max(1,nearest.range.length))
                    let translated=page.ranges[nearest.index]
                    let offset=Int(min(1,max(0,within))*CGFloat(max(0,translated.length-1)))
                    let glyph=layout.glyphRange(forCharacterRange:NSRange(location:translated.location+offset,length:1),actualCharacterRange:nil)
                    let line=layout.boundingRect(forGlyphRange:glyph,in:container)
                    y=view.textContainerOrigin.y+line.midY-clip.bounds.height*position.viewportFraction
                }
            }
            y=min(maximum,max(0,y))
            if abs(clip.bounds.minY-y)>1 {
                clip.scroll(to:NSPoint(x:clip.bounds.minX,y:y))
                scroll.reflectScrolledClipView(clip)
            }
        }
        func textViewDidChangeSelection(_ notification:Notification) {
            guard !updating,let view=notification.object as? NSTextView else{return}
            let range=view.selectedRange()
            if range.length>0 {pick(range)}
        }
    }
    func makeCoordinator()->Coordinator {Coordinator(self)}
    func makeNSView(context:Context)->NSScrollView {
        let scroll=ScrollView()
        scroll.verticalScrollElasticity = .none
        scroll.hasVerticalScroller=true;scroll.autohidesScrollers=true;scroll.drawsBackground=false
        let view=TextView(frame:.zero)
        view.isEditable=false;view.isSelectable=true;view.isRichText=true;view.drawsBackground=false
        view.isVerticallyResizable=true;view.isHorizontallyResizable=false;view.autoresizingMask=[.width]
        view.textContainer?.widthTracksTextView=true
        view.textContainer?.lineFragmentPadding=0
        view.textContainerInset=NSSize(width:16,height:14)
        view.delegate=context.coordinator
        view.setAccessibilityLabel("中文译文")
        scroll.documentView=view
        return scroll
    }
    func updateNSView(_ scroll:NSScrollView,context:Context) {
        guard let scroll=scroll as? ScrollView, let view=scroll.documentView as? TextView else{return}
        let c=context.coordinator;c.parent=self;c.updating=true
        defer {c.updating=false}
        view.picked={ [weak c] in c?.pick($0) }
        scroll.moved = { [weak c, weak scroll] in if let scroll {c?.userScrolled(scroll)} }
        scroll.turn = turnPage.map { turn in
            { [weak c] direction in
                let moved=turn(direction)
                if moved {c?.cancelScroll()}
                return moved
            }
        }
        if onScroll == nil {c.cancelScroll()}
        if c.rendered != window {
            let anchor=c.position(in:view,scroll:scroll)
            let string=window.translation.styledText()
            view.textStorage?.setAttributedString(string)
            view.setSelectedRange(NSRange(location:0,length:0))
            view.sizeToFit()
            c.rendered=window;c.mark=[];c.resetPositions()
            if let anchor {c.restore(anchor,in:view,scroll:scroll)}
        }
        if let viewport {c.follow(viewport,in:view,scroll:scroll)} else {c.followed=nil}
        if let entry,let portion=window.portion(for:entry.page),let extent=c.pageRect(portion,in:view),c.appliedEntry != entry.id {
            c.appliedEntry=entry.id
            c.place(entry.fromBelow ? extent.maxY-scroll.contentView.bounds.height : extent.minY-view.textContainerOrigin.y,in:scroll)
        }
        if c.mark != highlight || (!highlight.isEmpty && c.alignedLine != readingLine) {
            guard let layout=view.layoutManager else{return}
            let length=window.translation.text.utf16.count
            layout.removeTemporaryAttribute(.backgroundColor,forCharacterRange:NSRange(location:0,length:length))
            c.mark=highlight;c.alignedLine=readingLine
            let visible=highlight.filter { $0.length>0 && NSMaxRange($0)<=length }
            if let first=visible.first {
                if view.selectedRange().length>0 {view.setSelectedRange(NSRange(location:first.location,length:0))}
                for range in visible {
                    layout.addTemporaryAttribute(.backgroundColor,value:NSColor.systemYellow.withAlphaComponent(0.4),forCharacterRange:range)
                }
                if let line = readingLine, let container = view.textContainer {
                    layout.ensureLayout(for: container)
                    let glyph = layout.glyphIndexForCharacter(at: first.location)
                    let bounds = layout.lineFragmentUsedRect(forGlyphAt: glyph, effectiveRange: nil)
                    let clip = scroll.contentView
                    let windowRect = clip.convert(clip.bounds, to: nil)
                    // Across columns, place the first translated line opposite the source line.
                    // In a stacked reader the same fraction of each pane is the nearest equivalent.
                    let stacked = (windowRect.minX...windowRect.maxX).contains(line.windowPoint.x)
                    let desired = stacked ? clip.bounds.height * line.viewportFraction : windowRect.maxY - line.windowPoint.y
                    let inset = min(bounds.height / 2, clip.bounds.height / 2)
                    let screenY = min(max(inset, desired), clip.bounds.height - inset)
                    let top = view.textContainerOrigin.y + bounds.midY - screenY
                    let maximum = max(0, view.bounds.height - clip.bounds.height)
                    clip.scroll(to: NSPoint(x: clip.bounds.minX, y: min(maximum, max(0, top))))
                    scroll.reflectScrolledClipView(clip)
                } else {
                    view.scrollRangeToVisible(first)
                }
            }
        }
    }
    static func dismantleNSView(_ scroll:NSScrollView, coordinator:Coordinator) {
        coordinator.cancelScroll()
        if let scroll=scroll as? ScrollView {scroll.moved=nil;scroll.turn=nil}
    }
}

@MainActor struct LiteratureBilingualReader: View {
    @EnvironmentObject private var model:WorkspaceModel
    let project:String,document:String
    let page:Int
    let revision:String
    var pageCount:Int = 0
    var pdfSelection:LiteraturePDFPreview.Selection?
    var viewport:LiteraturePDFPreview.Viewport?=nil
    var pdfPath: String? = nil
    var readingPair: PDFReadingPair?
    var resumeSync: () -> Void = {}
    var locate:(LiteraturePDFPreview.Target)->Void
    var writingSelection: ((LiteratureWritingSelection?) -> Void)? = nil
    var sha256 = ""
    var translationOnly = false
    @State private var translatedExcerpt: LiteratureWritingSelection?
    @State private var pinnedPage:Int?
    @State private var entry: SelectableTranslation.PageEntry?

    @State private var display=TranslatedPage()
    @State private var adjacent: [Int: TranslatedPage] = [:]
    @State private var highlight:[NSRange]=[]
    @State private var loadedPage=0
    @State private var issue=""
    @State private var missingUnits=0
    @State private var stateText=""
    @State private var loading=false
    @State private var retry=0
    @State private var selectionTask:Task<Void,Never>?
    @State private var retryRequested=false
    @State private var completePage: Int?
    private var readingPage:Int {pinnedPage ?? page}
    private var followsPDF:Bool {pinnedPage==nil}
    private var request:[String:Any] {["projectId":project,"documentId":document,"page":readingPage,"indexRevision":revision]}

    var body:some View {
        VStack(spacing:0) {
            readerContent
            if completePage != readingPage, !issue.isEmpty || (pdfPath != nil && !stateText.isEmpty) {
                Divider()
                HStack(spacing:8) {
                    if loading { ProgressView().controlSize(.mini) }
                    Text(issue.isEmpty ? stateText : issue)
                        .font(.caption).foregroundStyle(Ink.muted).lineLimit(2)
                    Spacer(minLength:4)
                    if !issue.isEmpty {
                        Button(L(missingUnits>0 ? "补译" : "重试本页"), action:retryPage).buttonStyle(.link)
                            .accessibilityIdentifier("literature.reader.retry-translation")
                    }
                }.padding(.horizontal,12).padding(.vertical,6)
                    .accessibilityIdentifier("literature.reader.translation-status")
            }
        }
        .task(id:[String(readingPage),revision,model.model,String(model.modelReady),String(retry)]) {await load()}
        .task(id:[String(readingPage),revision]) {await prefetchNeighbors()}
        .onChange(of:page) { _,newPage in if entry?.page != newPage {entry=nil} }
        .onChange(of:viewport) { _,position in
            if position != nil {entry=nil;selectionTask?.cancel()}
        }
        .onChange(of:pdfSelection){_,value in
            if let value {
                translatedExcerpt=nil
                if pinnedPage != nil && pinnedPage != value.page {pinnedPage=value.page}
                selectEnglish(value)
            } else { selectionTask?.cancel(); highlight=[] }
        }
        .onDisappear {selectionTask?.cancel();readingPair?.setEnabled(true)}
    }

    private var readerContent: some View {
        Group {
            if let pdfPath {
                LiteratureTranslatedPDF(path:pdfPath,page:readingPage,translations:translatedPages,
                    position:followsPDF ? viewport : nil,readingPair:followsPDF ? readingPair : nil,
                    showsUnplacedProse: completePage == readingPage,
                    highlightedPage:loadedPage,highlight:highlight,moved:{ value in
                        if followsPDF {
                            locate(.init(page:value.page,quote:"",context:"",fromTranslation:true,scrollPosition:
                                .init(original:"",unitFraction:0,pageFraction:value.pageFraction,viewportFraction:value.viewportFraction)))
                        } else if pinnedPage != value.page {pinnedPage=value.page}
                    },selected:selectChinese)
                    .id(pdfPath+revision)
            } else {translationView}
        }.frame(maxWidth:.infinity,maxHeight:.infinity)
        .background(Ink.surface)
        .modifier(ReaderQuestionLayout { presented in
            LiteratureQuestionDrawer(project:project,document:document,page:readingPage,revision:revision,sha256:sha256,
                selection:translatedExcerpt ?? pdfSelection.map(LiteratureWritingSelection.init),locate:locate,open:presented) {
                    if !translationOnly {synchronizationButton}
                }
        })
    }

    private func retryPage() {
        retryRequested=true
        retry+=1
    }

    private var synchronizationButton: some View {
        Button {
            if followsPDF {pinnedPage=page;readingPair?.setEnabled(false)}
            else {pinnedPage=nil;entry=nil;readingPair?.setEnabled(true);resumeSync()}
        } label:{
            Image(systemName:followsPDF ? "link" : "link.slash").font(.system(size:13,weight:.medium))
                .foregroundStyle(followsPDF ? Ink.accent : Ink.muted).frame(width:27,height:24)
        }.buttonStyle(.plain).help(L(followsPDF ? "暂停双向同步滚动" : "同步滚动原文与译文"))
            .accessibilityLabel(L("同步滚动原文与译文")).accessibilityValue(L(followsPDF ? "开启" : "关闭"))
    }

    private var translatedPages: [Int: TranslatedPage] {
        var pages=adjacent.filter{abs($0.key-readingPage)<=2}
        if loadedPage>0, abs(loadedPage-readingPage)<=2, !display.units.isEmpty {pages[loadedPage]=display}
        return pages
    }

    private var translationView: some View {
        let window=TranslationWindow(followsPDF ? translatedPages : translatedPages.filter{$0.key==readingPage})
        let origin=window.portion(for:loadedPage)?.text.location ?? 0
        let marks=highlight.map{NSRange(location:$0.location+origin,length:$0.length)}
        let position = followsPDF && viewport?.page == page ? viewport : nil
        let scroll: ((Int,LiteraturePDFPreview.TranslationScroll) -> Void)?
        if followsPDF {scroll = { physical, position in scrollOriginal(physical, position) }} else {scroll=nil}
        let turn: ((Int) -> Bool)? = followsPDF ? { turnFromTranslation($0) } : nil
        return SelectableTranslation(window:window,highlight:marks,readingLine:pdfSelection?.readingLine,
            viewport:position,onScroll:scroll,didScroll:{selectionTask?.cancel()},
            turnPage:turn,entry:followsPDF ? entry : nil,changed:selectChinese)
            .frame(maxWidth:.infinity,maxHeight:.infinity)
            .overlay { if window.portions.isEmpty { translationStatus } }
    }

    private var translationStatus: some View {
        VStack(spacing:8) {
            if loading { ProgressView().controlSize(.small) }
            if !stateText.isEmpty {
                Text(stateText).font(.callout).foregroundStyle(Ink.muted).multilineTextAlignment(.center)
            }
            if !model.modelReady && issue.isEmpty {
                Button("模型设置") { model.showingSettings=true }.buttonStyle(.link)
            }
        }.padding(12)
    }

    private func scrollOriginal(_ physical:Int,_ position:LiteraturePDFPreview.TranslationScroll) {
        guard followsPDF,physical==loadedPage || adjacent[physical] != nil,
              !loading || physical==readingPage || adjacent[readingPage] != nil else{return}
        locate(.init(page:physical,quote:"",context:"",fromTranslation:true,scrollPosition:position))
    }

    private func turnFromTranslation(_ direction:Int)->Bool {
        let destination=page+direction
        guard followsPDF,!loading,(loadedPage==page || !issue.isEmpty),
              destination>0,destination<=pageCount else{return false}
        selectionTask?.cancel()
        let bottom=direction<0
        entry = .init(page:destination,fromBelow:bottom)
        let edge:CGFloat=bottom ? 1 : 0
        locate(.init(page:destination,quote:"",context:"",fromTranslation:true,
                     scrollPosition:.init(original:"",unitFraction:edge,pageFraction:edge,viewportFraction:edge)))
        return true
    }

    private func remember(_ value:TranslatedPage,at page:Int,complete:Bool=false) {
        guard abs(page-readingPage)<=2, !value.units.isEmpty || complete else{return}
        if adjacent[page] != value {adjacent[page]=value}
        adjacent=adjacent.filter { abs($0.key-readingPage)<=2 }
    }

    private func prefetchNeighbors() async {
        let current=readingPage
        for next in [current+1,current-1,current+2,current-2] where next>0 && next<=pageCount && adjacent[next]==nil {
            var args=request
            args["page"]=next
            guard let reply=try? await model.call("literatureReadingPage",args,timeout:15),
                  !Task.isCancelled,readingPage==current,adjacent[next]==nil else{continue}
            remember(TranslatedPage(reply.objects("rows").map(ReadingUnit.init)),at:next,complete:reply["complete"] as? Bool == true)
        }
    }

    #if VOLT_NATIVE_TESTS
    static func fixture(_ units:[ReadingUnit], page:Int=1, selection:LiteraturePDFPreview.Selection?=nil,viewport:LiteraturePDFPreview.Viewport?=nil,
                        pdfPath:String?=nil,missingUnits:Int=0,
                        locate:@escaping (LiteraturePDFPreview.Target)->Void)->Self {
        var view=Self(project:"",document:"fixture",page:page,revision:"test",pdfSelection:selection,viewport:viewport,pdfPath:pdfPath,locate:locate)
        view._display=State(initialValue:TranslatedPage(units));view._loadedPage=State(initialValue:page)
        if missingUnits>0 {
            view._missingUnits=State(initialValue:missingUnits)
            view._issue=State(initialValue:String(format:L("本页还有 %ld 段待译"),missingUnits))
        }
        return view
    }
    #endif

    private func load() async {
        guard !project.isEmpty else{return}
        let target=readingPage
        selectionTask?.cancel();highlight=[]
        if let existing=adjacent[target] {display=existing;loadedPage=target}
        else if !display.units.isEmpty {remember(display,at:loadedPage)}
        loading=true;issue="";missingUnits=0;stateText=L("正在读取本页…")
        defer {if !Task.isCancelled {loading=false}}
        do {
            var args=request
            if model.modelReady {args["prepare"]=true}
            if retryRequested {args["retry"]=true;retryRequested=false}
            var value=try await model.call("literatureReadingPage",args,timeout:30)
            args.removeValue(forKey:"retry")
            while !Task.isCancelled {
                let complete=value["complete"] as? Bool == true
                completePage=complete ? target : nil
                let translated=TranslatedPage(value.objects("rows").map(ReadingUnit.init))
                if !translated.units.isEmpty || complete {
                    remember(translated,at:target,complete:complete)
                    if display != translated || loadedPage != target {
                        display=translated;loadedPage=target
                        if let pdfSelection {selectEnglish(pdfSelection)}
                    }
                }
                let preparation=value.object("preparation")
                if complete {
                    stateText=translated.units.isEmpty ? (value.string("pageStatus")=="needs_ocr" ? "此页需要文字识别。" : "此页没有需要翻译的正文。") : ""
                    return
                }
                if !model.modelReady {
                    stateText = translated.units.isEmpty
                        ? L("本页尚未翻译，当前显示原文。")
                        : L("本页译文尚未完成，连接模型后可继续。")
                    return
                }
                if preparation.string("status")=="paused" {
                    missingUnits=preparation.int("missingUnits")
                    issue=missingUnits>0 ? String(format:L("本页还有 %ld 段待译"),missingUnits) : preparation.string("issue",L("翻译已暂停。"))
                    stateText=""
                    return
                }
                stateText=L("正在翻译本页…")
                if preparation.isEmpty {
                    args["translate"]=true
                    let remaining=value.int("remainingUnits")
                    value=try await model.call("literatureReadingPage",args,timeout:112)
                    if value.int("remainingUnits")>=remaining && value["complete"] as? Bool != true {
                        throw WorkflowInputError("本页翻译尚未完成。")
                    }
                } else {
                    try await Task.sleep(for:.milliseconds(850))
                    value=try await model.call("literatureReadingPage",args,timeout:30)
                }
            }
        } catch {if !Task.isCancelled {issue=error.localizedDescription;stateText=""}}
    }

    private func selectEnglish(_ selected:LiteraturePDFPreview.Selection) {
        guard readingPage==loadedPage,selected.page==readingPage,!display.units.isEmpty else{return}
        selectionTask?.cancel()
        let hits=display.sourceHits(for:selected)
        var fixed=[NSRange](), pending=[AlignmentRequest]()
        let raw=selected.pageText as NSString
        for hit in hits {
            let i=hit.unit, unit=display.units[i]
            let index=PDFQuoteLocator.PageIndex(unit.original)
            if selected.covers(hit.range),
                PDFQuoteLocator.sameReaderText(unit.original,raw.substring(with:hit.range)) {
                fixed.append(display.ranges[i])
                continue
            }
            // A located term in a broken PDF text layer is evidence for that
            // term alone. An exact intersection can resolve a longer phrase.
            let pieces=selected.physicalRanges.map { NSIntersectionRange($0,hit.range) }.filter { $0.length>0 }
            guard let first=pieces.first else{continue}
            let envelope=pieces.dropFirst().reduce(first,NSUnionRange)
            let source=selected.covers(envelope) ? raw.substring(with:envelope) : selected.text
            let matches=index.ranges(of:source)
            if matches.count==1 {
                let term=unit.terms.first { PDFQuoteLocator.sameReaderText($0.en,source) && index.ranges(of:$0.en)==matches }
                if let literal=term?.zh ?? unit.sharedLiteral(source),let local=unit.uniqueTranslation(literal) {
                    fixed.append(NSRange(location:display.ranges[i].location+local.location,length:local.length))
                    continue
                }
                let phrase=(unit.original as NSString).substring(with:matches[0])
                pending.append(.init(index:i,offset:matches[0].location,text:phrase))
            } else if let term=unit.terms.first(where:{PDFQuoteLocator.sameReaderText($0.en,source)}),
                      index.ranges(of:term.en).count==1,let local=unit.uniqueTranslation(term.zh) {
                fixed.append(NSRange(location:display.ranges[i].location+local.location,length:local.length))
            }
        }
        highlight=fixed.sorted{$0.location<$1.location}
        refine(pending,language:"en",page:readingPage,snapshot:display) { pairs in
            let refined=pairs.compactMap { i,value -> NSRange? in
                guard let local=display.units[i].uniqueTranslation(value) else{return nil}
                return NSRange(location:display.ranges[i].location+local.location,length:local.length)
            }
            highlight=(fixed+refined).sorted{$0.location<$1.location}
        }
    }
    private func selectChinese(_ physical:Int,_ range:NSRange) {
        selectionTask?.cancel()
        publishWritingSelection(nil)
        guard let translation=physical==loadedPage ? display : adjacent[physical] else{return}
        let span=range.length==0 ? NSRange(location:range.location,length:1) : range
        let indices=translation.indices(for:span)
        guard !indices.isEmpty else{return}
        highlight=[]
        var exact=[Int:String](), pending=[AlignmentRequest]()
        for i in indices {
            let unit=translation.units[i], bounds=translation.ranges[i]
            let overlap=NSIntersectionRange(bounds,span)
            let local=NSRange(location:overlap.location-bounds.location,length:overlap.length)
            if range.length==0 || overlap==bounds {
                exact[i]=unit.original
                continue
            }
            let selected=(unit.translation as NSString).substring(with:local)
            let index=PDFQuoteLocator.PageIndex(unit.original)
            let term=unit.terms.first { unit.uniqueTranslation($0.zh)==local && index.ranges(of:$0.en).count==1 }
            if let match=term?.en ?? unit.sharedLiteral(selected) {exact[i]=match}
            else {pending.append(.init(index:i,offset:local.location,text:selected))}
        }
        func show(_ values:[Int:String]) {
            let fragments=indices.compactMap { i -> LiteraturePDFPreview.Target.Fragment? in
                guard let quote=values[i] else{return nil}
                return .init(quote:quote,context:translation.units[i].original,heading:translation.units[i].role == .heading)
            }
            if !translationOnly {
                locate(.init(page:physical,quote:"",context:"",fromTranslation:true,fragments:fragments))
            }
            let chinese=translation.text as NSString
            if range.location != NSNotFound,range.length>0,
               NSMaxRange(range)<=chinese.length,fragments.count==indices.count {
                publishWritingSelection(.init(page:physical,excerpt:fragments.map(\.quote).joined(separator:" "),
                    translation:chinese.substring(with:range)))
            }
        }
        show(exact)
        refine(pending,language:"zh",page:physical,snapshot:translation) { pairs in
            show(exact.merging(pairs){_,new in new})
        }
    }

    private struct AlignmentRequest {
        let index:Int, offset:Int, text:String
    }
    private func refine(_ pending:[AlignmentRequest],language:String,page destination:Int,snapshot:TranslatedPage,apply:@escaping ([Int:String])->Void) {
        guard !pending.isEmpty else{return}
        var scope=request
        scope["page"]=destination
        scope["allowModel"]=model.modelReady
        selectionTask=Task {
            do {
                try await Task.sleep(for:.milliseconds(320))
                var matches=[Int:String]()
                for part in pending.prefix(4) {
                    guard !Task.isCancelled else{return}
                    let selected=part.text.trimmingCharacters(in:.whitespacesAndNewlines)
                    guard !selected.isEmpty,selected.count<=700,
                          let local=part.text.range(of:selected) else{continue}
                    var args=scope
                    args["unit"]=snapshot.units[part.index].id
                    args["language"]=language
                    args["selection"]=selected
                    args["offset"]=part.offset+part.text[..<local.lowerBound].utf16.count
                    if let reply=try? await model.call("literatureAlignSelection",args,timeout:110),
                       !reply.string("text").isEmpty {matches[part.index]=reply.string("text")}
                }
                let current=destination==loadedPage ? display : adjacent[destination]
                guard !Task.isCancelled,!matches.isEmpty,snapshot==current else{return}
                apply(matches)
            } catch { return }
        }
    }
    private func publishWritingSelection(_ value: LiteratureWritingSelection?) {
        translatedExcerpt=value
        writingSelection?(value)
    }
}
