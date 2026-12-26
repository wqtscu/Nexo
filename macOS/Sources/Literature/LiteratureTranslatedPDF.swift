import AppKit
import PDFKit
import QuartzCore
import SwiftUI

struct ReaderEdition {
    let content:ChinesePDFEdition.Result
    let image:CGImage

    init?(_ content:ChinesePDFEdition.Result) {
        guard let provider=CGDataProvider(data:content.data as CFData),
              let document=CGPDFDocument(provider),
              let image=Self.draw(document,at:1) else {return nil}
        self.content=content
        self.image=image
    }

    static func draw(_ document:CGPDFDocument,at physical:Int) -> CGImage? {
        guard !Task.isCancelled,let page=document.page(at:physical) else {return nil}
        let crop=page.getBoxRect(.cropBox)
        guard crop.width>=1,crop.height>=1,crop.width.isFinite,crop.height.isFinite else {return nil}
        let scale=min(2,1800/max(crop.width,crop.height))
        let rotated=page.rotationAngle % 180 != 0
        let oriented=CGRect(x:0,y:0,width:rotated ? crop.height : crop.width,
                            height:rotated ? crop.width : crop.height)
        let width=Int(ceil(oriented.width*scale))
        let height=Int(ceil(oriented.height*scale))
        guard let context=CGContext(data:nil,width:width,height:height,bitsPerComponent:8,bytesPerRow:0,
                                   space:CGColorSpaceCreateDeviceRGB(),
                                   bitmapInfo:CGImageAlphaInfo.noneSkipLast.rawValue) else {return nil}
        let rect=CGRect(x:0,y:0,width:width,height:height)
        context.setFillColor(CGColor(gray:1,alpha:1))
        context.fill(rect)
        // Scale the oriented crop explicitly to keep the figure at the same page position.
        context.scaleBy(x:CGFloat(width)/oriented.width,y:CGFloat(height)/oriented.height)
        context.concatenate(page.getDrawingTransform(.cropBox,rect:oriented,rotate:0,preserveAspectRatio:false))
        withExtendedLifetime(document) {context.drawPDFPage(page)}
        return context.makeImage()
    }
}

/// A second continuous PDFKit document. Only the pages around the reading line
/// are typeset, in the original PDF coordinate system.
@MainActor struct LiteratureTranslatedPDF: View {
    private struct Typesetting: Equatable {
        let translations: [Int: TranslatedPage]
        let fontPercent: Int
    }
    private struct PageOutput {
        let edition: ReaderEdition?
        let unplacedProse: [ChinesePDFEdition.UnplacedProse]
    }
    @AppStorage(ChinesePDFEdition.fontScaleKey) private var fontPercent = 100
    let path: String
    let page: Int
    let translations: [Int: TranslatedPage]
    let position: LiteraturePDFPreview.Viewport?
    var readingPair: PDFReadingPair?
    var showsUnplacedProse = false
    let highlightedPage: Int
    let highlight: [NSRange]
    let moved: (LiteraturePDFPreview.Viewport) -> Void
    let selected: (Int, NSRange) -> Void
    @State private var editions: [Int: ReaderEdition] = [:]
    @State private var rendered: [Int: Typesetting] = [:]
    @State private var unplacedProse: [Int: [ChinesePDFEdition.UnplacedProse]] = [:]
    @State private var showingUnplacedProse = false

    var body: some View {
        VStack(alignment:.trailing,spacing:0) {
            TranslatedPDFDocument(path:path,page:page,editions:editions,position:position,
                readingPair:readingPair,highlightedPage:highlightedPage,highlight:highlight,moved:moved,selected:selected)
                .accessibilityLabel(L("中文排版 PDF"))
            if showsUnplacedProse, rendered[page]?.fontPercent == fontPercent,
               rendered[page]?.translations[page] == translations[page],
               let prose = unplacedProse[page], !prose.isEmpty {
                Divider()
                unplacedButton(prose)
            }
        }
            .task(id: Typesetting(translations:translations,fontPercent:fontPercent)) { await typeset() }
            .onChange(of:page) { _,_ in showingUnplacedProse = false }
    }

    private func unplacedButton(_ prose: [ChinesePDFEdition.UnplacedProse]) -> some View {
        Button { showingUnplacedProse.toggle() } label: {
            Label(L("查看未排入的译文"),systemImage:"text.alignleft").font(.caption)
        }
        .buttonStyle(.link)
        .padding(.horizontal,12).padding(.vertical,6)
        .accessibilityIdentifier("literature.reader.unplaced-translation")
        .popover(isPresented:$showingUnplacedProse, arrowEdge:.bottom) {
            VStack(alignment:.leading,spacing:10) {
                Text(L("本页未排入的译文")).font(.headline)
                ScrollView {
                    VStack(alignment:.leading,spacing:12) {
                        ForEach(prose) { row in
                            Text(row.text).textSelection(.enabled)
                                .frame(maxWidth:.infinity,alignment:.leading)
                        }
                    }
                    .padding(.trailing,6)
                }
            }
            .padding(14)
            .frame(width:370,height:220)
            .accessibilityIdentifier("literature.reader.unplaced-translation-content")
        }
    }

    private func typeset() async {
        let drawingOrder = translations.keys.sorted { abs($0-page) < abs($1-page) }
        for physical in drawingOrder {
            guard !Task.isCancelled, let translation=translations[physical] else { continue }
            let size=fontPercent
            let request=Typesetting(translations:[physical:translation],fontPercent:size)
            guard rendered[physical] != request else { continue }
            let local=path
            let worker=Task.detached(priority:.userInitiated) { () -> PageOutput? in
                guard !Task.isCancelled,let pdf=PDFDocument(url:URL(fileURLWithPath:local)),
                      let source=pdf.page(at:physical-1) else {return nil}
                return withExtendedLifetime(pdf) {
                    let edition=ChinesePDFEdition.render(source,rows:translation.units,fontPercent:size)
                        .flatMap(ReaderEdition.init)
                    return PageOutput(edition:edition,unplacedProse:edition?.content.unplacedProse ??
                        ChinesePDFEdition.unplacedProse(in:translation))
                }
            }
            let output=await withTaskCancellationHandler(operation:{await worker.value},onCancel:{worker.cancel()})
            guard !Task.isCancelled else { return }
            rendered[physical]=request
            editions[physical]=output?.edition
            unplacedProse[physical]=output?.unplacedProse
        }
        if editions.count>5 {
            let keep=Set(editions.keys.sorted { abs($0-page)<abs($1-page) }.prefix(5))
            editions=editions.filter{keep.contains($0.key)}
            rendered=rendered.filter{keep.contains($0.key)}
        } else if rendered.count>20 {
            rendered=rendered.filter{abs($0.key-page)<=9 || editions[$0.key] != nil}
        }
        unplacedProse = unplacedProse.filter { rendered[$0.key] != nil }
    }
}

private struct TranslatedPDFDocument: NSViewRepresentable {
    let path: String
    let page: Int
    let editions: [Int: ReaderEdition]
    let position: LiteraturePDFPreview.Viewport?
    var readingPair: PDFReadingPair?
    let highlightedPage: Int
    let highlight: [NSRange]
    let moved: (LiteraturePDFPreview.Viewport) -> Void
    let selected: (Int,NSRange) -> Void

    final class Host: NSView {
        let pdf = TranslatedPDFView()

        override init(frame: NSRect) {
            super.init(frame: frame)
            for view in [pdf,pdf.paper] {
                view.translatesAutoresizingMaskIntoConstraints=false
                addSubview(view)
                NSLayoutConstraint.activate([
                    view.leadingAnchor.constraint(equalTo:leadingAnchor),
                    view.trailingAnchor.constraint(equalTo:trailingAnchor),
                    view.topAnchor.constraint(equalTo:topAnchor),
                    view.bottomAnchor.constraint(equalTo:bottomAnchor)
                ])
            }
        }

        required init?(coder: NSCoder) { nil }

        override func layout() {
            super.layout()
            pdf.layoutEditions()
        }
    }

    func makeNSView(context: Context) -> Host { Host(frame: .zero) }

    func updateNSView(_ host: Host, context: Context) {
        let pdf = host.pdf
        pdf.moved=moved
        pdf.selected=selected
        pdf.readingPair=readingPair
        pdf.prepare(path:path,page:page,editions:editions)
        if readingPair == nil, let position { pdf.follow(position) }
        else { pdf.lastFollow=nil }
        pdf.highlight(page:highlightedPage,ranges:highlight)
    }

    static func dismantleNSView(_ host: Host, coordinator: ()) {
        let pdf = host.pdf
        pdf.readerViewport.detach()
        pdf.readingPair=nil
        pdf.moved=nil
        pdf.selected=nil
        pdf.document=nil
    }
}

@MainActor final class TranslatedPDFView: LiteratureReadingPDFView {
    weak var readingPair: PDFReadingPair? {
        didSet {if oldValue !== readingPair {oldValue?.detach(.translation,view:self)}}
    }
    let readerViewport=PDFReadingViewportObserver()
    fileprivate let paper=TranslatedPaperSurface(frame:.zero)
    var moved: ((LiteraturePDFPreview.Viewport) -> Void)?
    var selected: ((Int,NSRange) -> Void)?
    var lastFollow: LiteraturePDFPreview.Viewport?
    private var pendingFollow: LiteraturePDFPreview.Viewport?
    private var sourcePath=""
    private var pendingPage:Int?
    private weak var watchedClip:NSClipView?
    private var liveScroll:NSObjectProtocol?
    private var scaleObserver:NSObjectProtocol?
    private var boundsObserver:NSObjectProtocol?
    private var interactiveUntil:TimeInterval=0
    private(set) var editions: [Int: ReaderEdition]=[:]
    private var overlays: [Int:TranslatedPageOverlay] = [:]
    private var highlightedPage=0
    private var highlightedRanges: [NSRange]=[]
    private var start: (page:Int, offset:Int)?
    private var local: (page:Int, range:NSRange)?
    private var pressedCitation: (page:Int, link:ChinesePDFEdition.CitationLink)?

    init() {
        super.init(frame:.zero)
        autoScales=true
        displayMode = .singlePageContinuous
        displaysPageBreaks=true
        backgroundColor = .windowBackgroundColor
        readerViewport.physicalOnly=true
        readerViewport.publish={ [weak self] value in
            guard let self else { return }
            if self.pendingFollow == nil,ProcessInfo.processInfo.systemUptime <= self.interactiveUntil {self.moved?(value)}
        }
        reflowChanged={ [weak self] active in
            guard let self else { return }
            if active { self.readerViewport.beginReflow() }
            else { self.readerViewport.endReflow(keptSelection:self.local != nil) }
        }
        scaleObserver=NotificationCenter.default.addObserver(forName:.PDFViewScaleChanged,
            object:self,queue:.main) { [weak self] _ in
                DispatchQueue.main.async {self?.layoutEditions()}
            }
    }

    required init?(coder: NSCoder) { nil }

    override func layout() {
        super.layout()
        loadDocumentIfReady()
        readingPair?.attach(self,side:.translation)
        if readingPair == nil {readerViewport.attach(to:self)}
        if let scroll=documentView?.enclosingScrollView,watchedClip !== scroll.contentView {
            if let liveScroll {NotificationCenter.default.removeObserver(liveScroll)}
            if let boundsObserver {NotificationCenter.default.removeObserver(boundsObserver)}
            let clip=scroll.contentView
            watchedClip=clip
            clip.postsBoundsChangedNotifications=true
            boundsObserver=NotificationCenter.default.addObserver(forName:NSView.boundsDidChangeNotification,
                object:clip,queue:.main){[weak self] _ in
                    MainActor.assumeIsolated{self?.layoutEditions()}
                }
            liveScroll=NotificationCenter.default.addObserver(forName:NSScrollView.didLiveScrollNotification,
                object:scroll,queue:.main){[weak self] _ in
                    MainActor.assumeIsolated{self?.beginInteractiveScroll()}
                }
        }
        layoutEditions()
        applyPending()
    }

    deinit {
        if let liveScroll {NotificationCenter.default.removeObserver(liveScroll)}
        if let scaleObserver {NotificationCenter.default.removeObserver(scaleObserver)}
        if let boundsObserver {NotificationCenter.default.removeObserver(boundsObserver)}
    }

    private func beginInteractiveScroll() {
        interactiveUntil=ProcessInfo.processInfo.systemUptime+0.3
        readerViewport.schedule()
    }

    override func scrollWheel(with event:NSEvent) {
        beginInteractiveScroll()
        super.scrollWheel(with:event)
    }

    override func keyDown(with event:NSEvent) {
        if (115...126).contains(event.keyCode) {beginInteractiveScroll()}
        super.keyDown(with:event)
    }

    func prepare(path: String, page: Int, editions next: [Int:ReaderEdition]) {
        if sourcePath != path {
            sourcePath=path
            interactiveUntil=0
            readerViewport.detach()
            readingPair?.detach(.translation,view:self)
            finishReflow()
            for overlay in overlays.values {overlay.removeFromSuperview()}
            overlays.removeAll()
            local=nil
            editions=next
            lastFollow=nil
            pendingFollow=nil
            pendingPage=page
            loadDocumentIfReady()
        } else {
            let changes=Set(editions.keys).union(next.keys).filter { editions[$0]?.content.data != next[$0]?.content.data }
            guard !changes.isEmpty else {return}
            editions=next
            for physical in changes { updateOverlay(at:physical) }
            layoutEditions()
        }
    }

    private func loadDocumentIfReady() {
        guard let pendingPage, bounds.width > 1, bounds.height > 1 else {return}
        self.pendingPage=nil
        document=PDFDocument(url:URL(fileURLWithPath:sourcePath))
        if let initial=document?.page(at:pendingPage-1) {go(to:initial)}
        readingPair?.attach(self,side:.translation)
        readingPair?.align()
    }

    fileprivate func layoutEditions() {
        guard let document,paper.bounds.width>1,paper.bounds.height>1 else{return}
        let viewport=paperViewport
        guard viewport.width>1,viewport.height>1,
              let first=page(for:CGPoint(x:viewport.midX,y:viewport.minY),nearest:true),
              let last=page(for:CGPoint(x:viewport.midX,y:viewport.maxY),nearest:true) else{return}
        let firstIndex=document.index(for:first)
        let lastIndex=document.index(for:last)
        guard firstIndex<document.pageCount,lastIndex<document.pageCount else{return}
        let numbers=max(1,min(firstIndex,lastIndex))...min(document.pageCount,max(firstIndex,lastIndex)+2)
        for (number,overlay) in overlays where !numbers.contains(number) {
            overlay.removeFromSuperview()
            overlays.removeValue(forKey:number)
        }
        for number in numbers {
            guard let page=document.page(at:number-1) else{continue}
            // Project the physical page into a clipped sibling of the PDFView.
            // Movement changes the position of each painted page without repainting it.
            let rect=paper.convert(convert(page.bounds(for:displayBox),from:page),from:self)
            guard !rect.isEmpty,rect.width.isFinite,rect.height.isFinite else{continue}
            let overlay=overlays[number] ?? TranslatedPageOverlay(frame:rect,crop:page.bounds(for:.cropBox),
                source:URL(fileURLWithPath:sourcePath),physical:number)
            if overlays[number] == nil {
                paper.addSubview(overlay)
                overlays[number]=overlay
                updateOverlay(at:number)
            }
            if overlay.frame != rect {overlay.frame=rect}
        }
    }

    private func updateOverlay(at number: Int) {
        guard let overlay=overlays[number] else {return}
        let edition=editions[number]
        overlay.setEdition(edition)
        var marked: [TranslatedPageOverlay.Marker] = []
        if let edition,number == highlightedPage {
            for line in edition.content.glyphs {
                marked += highlightedRanges.compactMap(line.bounds).map {
                    .init(rect:$0, color:NSColor.systemYellow.withAlphaComponent(0.50))
                }
            }
        }
        if let edition,let local,local.page == number {
            marked += edition.content.glyphs.compactMap { $0.bounds(for:local.range) }.map {
                .init(rect:$0, color:NSColor.systemBlue.withAlphaComponent(0.27))
            }
        }
        overlay.marked=marked
    }

    func follow(_ position: LiteraturePDFPreview.Viewport) {
        guard position != lastFollow else { return }
        lastFollow=position
        pendingFollow=position
        applyPending()
    }

    private func applyPending() {
        guard let position=pendingFollow, let page=document?.page(at:position.page-1) else { return }
        pendingFollow=nil
        let target=LiteraturePDFPreview.TranslationScroll(original:"",unitFraction:0,
            pageFraction:position.pageFraction,viewportFraction:position.viewportFraction)
        if scrollTranslation(target,on:page) {
            readerViewport.preserveReadingSelection()
        } else { pendingFollow=position }
    }

    func highlight(page:Int,ranges:[NSRange]) {
        guard highlightedPage != page || highlightedRanges != ranges else { return }
        if !ranges.isEmpty { local=nil }
        highlightedPage=page
        highlightedRanges=ranges
        redrawMarks()
    }

    private func redrawMarks() {
        for number in overlays.keys { updateOverlay(at:number) }
    }

    private func glyph(at point: CGPoint, physical: Int? = nil) -> (page:Int, offset:Int)? {
        guard let document else { return nil }
        let page=physical.flatMap { document.page(at:$0-1) } ?? self.page(for:point,nearest:false)
        guard let page else { return nil }
        let index=document.index(for:page)
        guard (0..<document.pageCount).contains(index) else{return nil}
        let number=index+1
        guard let edition=editions[number] else { return nil }
        let pdfPoint=convert(point,to:page)
        let line=edition.content.glyphs.min { a,b in
            func distance(_ rect:CGRect) -> CGFloat {
                hypot(max(0,rect.minX-pdfPoint.x,pdfPoint.x-rect.maxX),
                      2*max(0,rect.minY-pdfPoint.y,pdfPoint.y-rect.maxY))
            }
            return distance(a.bounds)<distance(b.bounds)
        }
        guard let line,physical != nil || line.bounds.insetBy(dx:-2,dy:-2).contains(pdfPoint) else { return nil }
        return (number,line.offset(at:pdfPoint.x))
    }

    override func mouseDown(with event:NSEvent) {
        let point=convert(event.locationInWindow,from:nil)
        if event.clickCount==1, let document, let page=page(for:point,nearest:false) {
            let number=document.index(for:page)+1
            let pdfPoint=convert(point,to:page)
            if let link=editions[number]?.content.citationLinks.first(where:{$0.bounds.insetBy(dx:-1,dy:-1).contains(pdfPoint)}) {
                pressedCitation=(number,link)
                start=nil
                return
            }
        }
        pressedCitation=nil
        guard let anchor=glyph(at:point),
              let edition=editions[anchor.page] else {
            local=nil;redrawMarks();super.mouseDown(with:event);return
        }
        window?.makeFirstResponder(self)
        let text=edition.content.text as NSString
        if event.clickCount>1 {
            let range=text.rangeOfComposedCharacterSequence(at:anchor.offset)
            local=(anchor.page,range);redrawMarks();selected?(anchor.page,range)
        } else {
            start=anchor
            local=nil
            redrawMarks()
        }
    }

    override func mouseDragged(with event:NSEvent) {
        if pressedCitation != nil { return }
        guard let start,let edition=editions[start.page],
              let end=glyph(at:convert(event.locationInWindow,from:nil),physical:start.page) else {
            if start == nil { super.mouseDragged(with:event) };return
        }
        let text=edition.content.text as NSString
        let first=text.rangeOfComposedCharacterSequence(at:min(start.offset,end.offset))
        let last=text.rangeOfComposedCharacterSequence(at:max(start.offset,end.offset))
        local=(start.page,NSUnionRange(first,last))
        redrawMarks()
    }

    override func mouseUp(with event:NSEvent) {
        if let pressed=pressedCitation {
            pressedCitation=nil
            let point=convert(event.locationInWindow,from:nil)
            if let origin=document?.page(at:pressed.page-1),
               pressed.link.bounds.insetBy(dx:-2,dy:-2).contains(convert(point,to:origin)),
               let page=document?.page(at:pressed.link.destination.page) {
                go(to:PDFDestination(page:page,at:pressed.link.destination.point))
            }
            return
        }
        guard start != nil else { super.mouseUp(with:event);return }
        start=nil
        if let local { selected?(local.page,local.range) }
    }

    override func copy(_ sender: Any?) {
        guard let local,let edition=editions[local.page] else { super.copy(sender);return }
        let text=(edition.content.text as NSString).substring(with:local.range)
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(text,forType:.string)
    }
}

@MainActor fileprivate final class TranslatedPaperSurface: NSView {
    override init(frame:NSRect) {
        super.init(frame:frame)
        wantsLayer=true
        layer?.masksToBounds=true
    }

    required init?(coder:NSCoder) {nil}

    override func hitTest(_ point:NSPoint)->NSView? {nil}

    override func draw(_ dirtyRect:NSRect) {
        NSColor.windowBackgroundColor.setFill()
        dirtyRect.fill()
    }
}

@MainActor private final class TranslatedPageOverlay: NSView {
    struct Marker: Equatable {
        let rect:CGRect
        let color:NSColor
    }

    private let crop:CGRect
    private let source:URL
    private let physical:Int
    private let highlights=CALayer()
    private var initialized=false
    private var data:Data?
    private var preview:Task<Void,Never>?
    var marked:[Marker]=[] {
        didSet {if marked != oldValue {layoutHighlights()}}
    }

    init(frame:NSRect,crop:CGRect,source:URL,physical:Int) {
        self.crop=crop
        self.source=source
        self.physical=physical
        super.init(frame:frame)
        let pageLayer=CALayer()
        pageLayer.contentsGravity = .resize
        pageLayer.masksToBounds=true
        pageLayer.addSublayer(highlights)
        layer=pageLayer
        wantsLayer=true
    }

    required init?(coder:NSCoder) {nil}
    deinit {preview?.cancel()}
    override func hitTest(_ point:NSPoint)->NSView? {nil}

    override func setFrameSize(_ newSize:NSSize) {
        let changed=bounds.size != newSize
        super.setFrameSize(newSize)
        if changed {layoutHighlights()}
    }

    func setEdition(_ edition:ReaderEdition?) {
        guard !initialized || data != edition?.content.data else {return}
        initialized=true
        data=edition?.content.data
        preview?.cancel()
        preview=nil
        setAccessibilityElement(edition != nil)
        setAccessibilityRole(.staticText)
        setAccessibilityLabel(edition?.content.text)
        show(edition?.image)
        guard edition==nil else {return}

        let source=self.source,physical=self.physical
        let worker=Task.detached(priority:.utility) { () -> CGImage? in
            guard !Task.isCancelled,let pdf=CGPDFDocument(source as CFURL) else {return nil}
            return ReaderEdition.draw(pdf,at:physical)
        }
        preview=Task { [weak self] in
            let image=await withTaskCancellationHandler(operation:{await worker.value},onCancel:{worker.cancel()})
            guard !Task.isCancelled,let self else {return}
            self.preview=nil
            self.show(image)
        }
    }

    private func show(_ image:CGImage?) {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        layer?.contents=image
        CATransaction.commit()
    }

    private func layoutHighlights() {
        guard crop.width>0,crop.height>0 else {return}
        let scaleX=bounds.width/crop.width,scaleY=bounds.height/crop.height
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        highlights.frame=bounds
        highlights.sublayers=marked.map { item in
            let rect=item.rect.offsetBy(dx:-crop.minX,dy:-crop.minY)
            let mark=CALayer()
            mark.frame=CGRect(x:rect.minX*scaleX,y:rect.minY*scaleY,width:rect.width*scaleX,height:rect.height*scaleY)
            mark.backgroundColor=item.color.cgColor
            return mark
        }
        CATransaction.commit()
    }
}
