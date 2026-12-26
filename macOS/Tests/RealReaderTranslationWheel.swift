import AppKit
import ApplicationServices
import PDFKit
import SwiftUI

/// Uses a real, offline-cached Zotero paper in the same two-pane view as the library.
/// Inputs are delivered only to the real Chinese scroll view, including the page edge.
@MainActor enum RealReaderTranslationWheel {
    private typealias Object = [String:Any]
    private final class Position: ObservableObject {
        @Published var page = 7 { didSet { if oldValue != page { transitions.append(page) } } }
        @Published var selection: LiteraturePDFPreview.Selection?
        @Published var viewport: LiteraturePDFPreview.Viewport?
        @Published var target: LiteraturePDFPreview.Target?
        var transitions = [7]
    }
    private struct Reader: View {
        @ObservedObject var position: Position
        let source: Object
        var body: some View {
            LiteraturePaperPane(project:source.object("document").string("projectId"), source:source, requestedPage:7,
                quote:"", bilingual:true, page:$position.page,
                selection:$position.selection, viewport:$position.viewport, target:$position.target)
        }
    }
    private struct Failure: LocalizedError { let errorDescription:String?; init(_ text:String){errorDescription=text} }

    static func wheel(_ scroll:NSScrollView, by points:CGFloat) throws {
        guard let cg = CGEvent(scrollWheelEvent2Source:nil, units:.pixel, wheelCount:1,
                               wheel1:Int32(-points.rounded()), wheel2:0, wheel3:0) else { throw Failure("Missing wheel event") }
        cg.setIntegerValueField(.scrollWheelEventIsContinuous,value:1)
        guard let event = NSEvent(cgEvent:cg) else { throw Failure("Invalid native wheel event") }
        scroll.scrollWheel(with:event)
    }

    /// The coordinate oracle only folds typography and whitespace. It is independent of the reader's locator.
    private static func uniqueRange(_ quote:String, in text:String)->NSRange? {
        func folded(_ string:String)->(String,[Int]) {
            var result="",positions=[Int](),offset=0
            for ch in string {
                let raw=String(ch)
                for s in raw.precomposedStringWithCompatibilityMapping.lowercased().unicodeScalars where CharacterSet.alphanumerics.contains(s) {
                    let piece=String(s)
                    result+=piece;positions.append(contentsOf:repeatElement(offset,count:piece.utf16.count))
                }
                offset+=raw.utf16.count
            }
            return (result,positions)
        }
        let (normalized,map)=folded(text),needle=folded(quote).0,raw=normalized as NSString
        guard !needle.isEmpty else{return nil}
        let found=raw.range(of:needle)
        guard found.location != NSNotFound else{return nil}
        let tail=NSRange(location:NSMaxRange(found),length:raw.length-NSMaxRange(found))
        guard raw.range(of:needle,options:[],range:tail).location==NSNotFound else{return nil}
        let start=map[found.location],end=map[NSMaxRange(found)-1]
        return NSRange(location:start,length:end-start+1)
    }

    static func run(fixtures:URL, output:URL) throws {
        let app=AXUIElementCreateApplication(getpid())
        _=AXUIElementSetAttributeValue(app,"AXManualAccessibility" as CFString,kCFBooleanTrue)
        _=AXUIElementSetAttributeValue(app,"AXEnhancedUserInterface" as CFString,kCFBooleanTrue)
        func object(_ name:String) throws -> Object {
            guard let raw = try JSONSerialization.jsonObject(with:Data(contentsOf:fixtures.appendingPathComponent(name))) as? Object else {
                throw Failure(name)
            }
            return raw
        }
        let pages=try object("pages.json"), source=pages.object("7").object("source")
        let rows=pages.object("7").objects("rows"), provenance=try object("provenance.json")
        guard (provenance["originalCachedPages"] as? [Int])?.contains(6)==true, rows.count>=35,
              FileManager.default.fileExists(atPath:source.string("path")) else {throw Failure("Missing verified Qian pages 6 and 7")}
        let model=WorkspaceModel(),data=fixtures.appendingPathComponent("data")
        let bridge=try CoreBridge(root:URL(fileURLWithPath:FileManager.default.currentDirectoryPath),dataRoot:data,
                                  workflowDirectory:data.appendingPathComponent("workflows"))
        defer{bridge.stop(waitForExit:true)}
        model.settings=["networkMode":"offline"];model.bridge=bridge
        let state=Position()
        let host=NSHostingView(rootView:Reader(position:state,source:source).environmentObject(model))
        let window=NSWindow(contentRect:NSRect(x:-16000,y:-16000,width:1000,height:484),styleMask:.borderless,backing:.buffered,defer:false)
        window.isReleasedWhenClosed=false;window.contentView=host;window.orderBack(nil);window.setFrameOrigin(NSPoint(x:-16000,y:-16000))
        defer{window.orderOut(nil);window.contentView=nil;window.close()}
        func child<T:NSView>(_ view:NSView,_ type:T.Type)->T? {
            if let v=view as? T{return v};return view.subviews.lazy.compactMap{child($0,type)}.first
        }
        func settle(_ seconds:Double){
            let end=Date(timeIntervalSinceNow:seconds)
            while Date()<end {host.layoutSubtreeIfNeeded();RunLoop.current.run(until:Date(timeIntervalSinceNow:0.012))}
        }
        func field()->NSTextView?{child(host,SelectableTranslation.TextView.self)}
        func wait(_ predicate:()->Bool)->Bool {
            let end=Date(timeIntervalSinceNow:5)
            while Date()<end {if predicate(){return true}; settle(0.035)}
            return predicate()
        }
        let loaded=wait{field()?.string.contains(rows[4].string("translation"))==true}
        guard loaded,let pdf=child(host,LiteraturePDFPreview.PreviewView.self)?.pdf,let document=pdf.document,
              let seventh=document.page(at:6),let pdfClip=pdf.documentView?.enclosingScrollView?.contentView else {throw Failure("Qian reader did not open on physical page 7")}
        let zoom=Double(ProcessInfo.processInfo.environment["NEXO_READER_TEST_SCALE"] ?? "") ?? 2.6
        pdf.autoScales=false;pdf.scaleFactor=zoom;settle(0.5)
        var results=[Object](),snapshots=[Object]()
        func snapshot()->Object {
            let page=pdf.visibleReadingPage.map{document.index(for:$0)+1} ?? 0
            let scroll=field()?.enclosingScrollView
            return ["page":state.page,"physical":page,"leftX":pdfClip.bounds.minX,"leftY":pdfClip.bounds.minY,
                    "rightY":scroll?.contentView.bounds.minY ?? -1,"rightHeight":scroll?.contentSize.height ?? -1,
                    "rightMax":max(0,(field()?.bounds.height ?? 0)-(scroll?.contentSize.height ?? 0)),
                    "transitions":state.transitions,"markedPDF":pdf.highlightedSelections?.count ?? 0,
                    "selectedChinese":field()?.selectedRange().length ?? -1]
        }
        func save() throws {
            let report:Object=["paper":provenance,"scale":zoom,"checks":results,"snapshots":snapshots]
            try JSONSerialization.data(withJSONObject:report,options:[.prettyPrinted,.sortedKeys])
                .write(to:output.appendingPathComponent("wheel-review.json"),options:.atomic)
        }
        func check(_ name:String,_ ok:Bool,_ details:Object=[:]) throws {
            results.append(details.merging(["name":name,"passed":ok]){_,new in new})
            snapshots.append(snapshot().merging(["case":name]){_,new in new});try save()
            print("\(ok ? "PASS":"FAIL") \(name)")
        }
        guard let firstScroll=field()?.enclosingScrollView else{throw Failure("Missing Chinese scroll view")}
        let initial=snapshot(),leftBefore=pdfClip.bounds.origin,rightBefore=firstScroll.contentView.bounds.minY
        snapshots.append(initial.merging(["case":"before-first-wheel"]){_,new in new})
        let limit=(field()?.bounds.height ?? 0)-firstScroll.contentSize.height
        try wheel(firstScroll,by:limit-rightBefore>120 ? 100 : -100)
        settle(0.45)
        let leftTravel=hypot(pdfClip.bounds.minX-leftBefore.x,pdfClip.bounds.minY-leftBefore.y)
        let rightTravel=abs(firstScroll.contentView.bounds.minY-rightBefore)
        try check("first-real-wheel-moves-both-visible-panes",leftTravel>2 && rightTravel>10 &&
                  field()?.visibleRect.isEmpty==false && !pdf.visiblePages.isEmpty,
                  ["pdfTravel":leftTravel,"chineseTravel":rightTravel])
        func moveTo(_ row:Int) throws -> Bool {
            guard let text=field(),let scroll=text.enclosingScrollView,let layout=text.layoutManager else{return false}
            let range=(text.string as NSString).range(of:rows[row].string("translation"))
            guard range.location != NSNotFound,range.length>0 else{return false}
            let glyphs=layout.glyphRange(forCharacterRange:range,actualCharacterRange:nil)
            var probe=glyphs.location,ownedLine:CGRect?
            while probe<NSMaxRange(glyphs) {
                var line=NSRange()
                let rect=layout.lineFragmentUsedRect(forGlyphAt:probe,effectiveRange:&line)
                if NSLocationInRange(layout.characterIndexForGlyph(at:line.location),range) {
                    ownedLine=rect.offsetBy(dx:0,dy:text.textContainerOrigin.y);break
                }
                probe=NSMaxRange(line)
            }
            guard let rect=ownedLine else{return false}
            for _ in 0..<20 {
                let current=scroll.contentView.bounds
                let delta=rect.midY-current.minY-current.height*0.24
                if abs(delta)<0.8{return true}
                try wheel(scroll,by:min(130,max(-130,delta)))
                settle(0.1)
            }
            return abs(rect.midY-scroll.contentView.bounds.minY-scroll.contentSize.height*0.24)<1.5
        }
        // PDFPage.string is UTF-16. characterBounds(at:) addresses the PDF's layout
        // characters and can point to a different word. PDFSelection accepts NSString ranges.
        func physicalGlyph(at utf16:Int)->CGRect? {
            seventh.selection(for:NSRange(location:utf16,length:1))?.bounds(for:seventh)
        }
        func toggleSync()->Bool {
            var visited=Set<ObjectIdentifier>()
            func prop(_ item:NSObject,_ key:String)->AnyObject? {
                let sel=NSSelectorFromString(key)
                return item.responds(to:sel) ? item.perform(sel)?.takeUnretainedValue() : nil
            }
            func button(_ item:NSObject)->NSObject? {
                guard visited.insert(ObjectIdentifier(item)).inserted else{return nil}
                if ["同步滚动原文与译文","跟随原文滚动"].contains(prop(item,"accessibilityLabel") as? String ?? "") {return item}
                for child in prop(item,"accessibilityChildren") as? [NSObject] ?? [] {if let result=button(child){return result}}
                return nil
            }
            let press=NSSelectorFromString("accessibilityPerformPress")
            guard let found=button(host),found.responds(to:press) else{return false}
            typealias Action = @convention(c) (NSObject,Selector) -> Bool
            return unsafeBitCast(found.method(for:press),to:Action.self)(found,press)
        }
        func verifyRow(_ row:Int,_ phrase:String,left:Bool,_ name:String) throws {
            let moved=try moveTo(row);settle(0.35)
            let pageString=seventh.string ?? "",ns=pageString as NSString
            let found=document.findString(phrase,withOptions:.caseInsensitive).filter{$0.pages==[seventh]}
            guard found.count==1,let prefix=uniqueRange(phrase,in:pageString),
                  let glyph=physicalGlyph(at:prefix.location),let matched=found.first else {
                throw Failure("Independent PDFKit search did not uniquely resolve " + phrase)
            }
            let screen=pdf.convert(glyph,from:seventh),midpoint=seventh.bounds(for:.cropBox).midX
            let letters=(prefix.location..<NSMaxRange(prefix)).filter{ns.character(at:$0)>32}
            let rects=letters.compactMap{physicalGlyph(at:$0)}.map{pdf.convert($0,from:seventh)}
            let visibleLetters=rects.filter{pdf.bounds.contains($0)}
            let lines=matched.selectionsByLine().map{pdf.convert($0.bounds(for:seventh),from:seventh)}
            let extent=lines.reduce(CGRect.null){$0.union($1)}
            let prefixClear=letters.count==visibleLetters.count && !lines.isEmpty && lines.allSatisfy{pdf.bounds.contains($0)}
            var evidence:Object=["sourceQuote":phrase,"translation":rows[row].string("translation"),"glyph":NSStringFromRect(glyph),
                                 "where":NSStringFromRect(screen),"viewport":NSStringFromRect(pdf.bounds),"movedChineseToRow":moved,
                                 "physicalPhraseWidth":extent.width,"visiblePhraseCharacters":visibleLetters.count,"phraseCharacters":letters.count,
                                 "selectionLines":lines.map(NSStringFromRect),"phraseFullyVisible":prefixClear]
            var readingUnitMatches=true,targetWordClear=false
            #if !NEXO_READER_LEGACY_BASELINE
            if let target=state.target?.scrollPosition {
                evidence["targetOriginal"]=target.original;evidence["targetFraction"]=target.unitFraction
                readingUnitMatches=target.original==rows[row].string("original")
                evidence["chineseReadingLineOwnsExpectedUnit"]=readingUnitMatches
                if let range=uniqueRange(target.original,in:pageString) {
                    let index=range.location+Int((CGFloat(range.length-1)*target.unitFraction).rounded())
                    guard let actual=physicalGlyph(at:index) else {throw Failure("Missing PDFKit selection for translated unit")}
                    let screen=pdf.convert(actual,from:seventh)
                    evidence["targetSourceIndex"]=index;evidence["targetSourceGlyph"]=(pageString as NSString).substring(with:NSRange(location:index,length:1))
                    evidence["targetPhysicalRect"]=NSStringFromRect(actual);evidence["targetWindowBounds"]=NSStringFromRect(screen)
                    evidence["targetGlyphVisible"]=pdf.bounds.intersects(screen)
                    evidence["targetPhysicalLine"]=seventh.selectionForLine(at:CGPoint(x:actual.midX,y:actual.midY))?.string ?? ""
                    if let focus=seventh.selectionForWord(at:CGPoint(x:actual.midX,y:actual.midY)) {
                        let ns=pageString as NSString
                        let letters=(0..<focus.numberOfTextRanges(on:seventh)).flatMap { n -> [Int] in
                            let span=focus.range(at:n,on:seventh)
                            return (span.location..<NSMaxRange(span)).filter{ns.character(at:$0)>32}
                        }
                        let seen=letters.compactMap{physicalGlyph(at:$0)}.filter{pdf.bounds.contains(pdf.convert($0,from:seventh))}
                        evidence["activeWord"]=focus.string ?? "";evidence["visibleWordCharacters"]=seen.count
                        evidence["wordCharacters"]=letters.count;targetWordClear=seen.count==letters.count && !letters.isEmpty
                    }
                }
            } else {readingUnitMatches=false}
            #endif
            let readable=targetWordClear && prefixClear
            try check(name,moved && readable && readingUnitMatches && (left ? glyph.midX<midpoint : glyph.midX>midpoint) && state.page==7,evidence)
            if name != "reverse-wheel-returns-to-left-column",let bitmap=host.bitmapImageRepForCachingDisplay(in:host.bounds) {
                host.cacheDisplay(in:host.bounds,to:bitmap)
                let frame=NSImage(size:host.bounds.size)
                frame.lockFocus()
                bitmap.draw(in:host.bounds)
                // PDFKit's tiled layer is absent from NSView backing snapshots. Repaint the
                // same physical visible pages at the live PDFKit coordinate transforms.
                if let cg=NSGraphicsContext.current?.cgContext {
                    cg.saveGState()
                    cg.clip(to:pdf.convert(pdf.bounds,to:nil))
                    for page in pdf.visiblePages {
                        let media=page.bounds(for:pdf.displayBox),rect=pdf.convert(pdf.convert(media,from:page),to:nil)
                        cg.saveGState();cg.translateBy(x:rect.minX,y:rect.minY)
                        cg.scaleBy(x:rect.width/media.width,y:rect.height/media.height)
                        page.draw(with:pdf.displayBox,to:cg);cg.restoreGState()
                    }
                    cg.restoreGState()
                }
                frame.unlockFocus()
                if let tiff=frame.tiffRepresentation,let png=NSBitmapImageRep(data:tiff)?.representation(using:.png,properties:[:]) {
                    try png.write(to:output.appendingPathComponent(left ? "qian-page7-left-column.png" : "qian-page7-right-column.png"))
                }
            }
        }
        try verifyRow(4,"Two potential plateaus",left:true,"chinese-wheel-left-column")
        try verifyRow(28,"The disappearance of the redox",left:false,"chinese-wheel-right-column")
        try verifyRow(4,"Two potential plateaus",left:true,"reverse-wheel-returns-to-left-column")
        let locked=pdfClip.bounds.origin,lockedChinese=field()?.visibleRect.minY ?? -1
        let paused=toggleSync();settle(0.2)
        let scrolled=try moveTo(28);settle(0.35)
        let pausedChinese=field()?.visibleRect.minY ?? -1
        try check("paused-chinese-wheel-is-independent",paused && scrolled && abs(pausedChinese-lockedChinese)>100 &&
                  hypot(pdfClip.bounds.minX-locked.x,pdfClip.bounds.minY-locked.y)<2)
        let resumed=toggleSync();settle(0.55)
        let returnedChinese=field()?.visibleRect.minY ?? -1
        try check("relink-restores-pdf-column",resumed && abs(returnedChinese-lockedChinese)<120 &&
                  abs(returnedChinese-pausedChinese)>100 &&
                  hypot(pdfClip.bounds.minX-locked.x,pdfClip.bounds.minY-locked.y)<2,
                  ["beforePause":lockedChinese,"duringPause":pausedChinese,"afterResume":returnedChinese])

        func edge(_ direction:CGFloat, target:Int) throws -> Bool {
            guard let scroll=field()?.enclosingScrollView else{return false}
            let original=state.page
            for _ in 0..<38 {
                guard state.page==original else{break}
                try wheel(scroll,by:direction*140);settle(0.12)
            }
            guard state.page==target else{return false}
            let first=pages.object(String(target)).objects("rows").first?.string("translation") ?? ""
            return wait{state.page==target && field()?.string.contains(first)==true}
        }
        let backward=try edge(-1,target:6);settle(0.3)
        let bottom=snapshot(),endGap=(bottom["rightMax"] as? CGFloat ?? 0)-(bottom["rightY"] as? CGFloat ?? -100)
        try check("previous-page-starts-at-its-bottom",backward && bottom.int("physical")==6 && endGap>=(-3) && endGap<40,
                  ["gapToBottom":endGap])
        let forward=try edge(1,target:7);settle(0.35)
        let top=snapshot(),fromTop=top["rightY"] as? CGFloat ?? -100
        try check("next-page-starts-at-its-top",forward && top.int("physical")==7 && abs(fromTop)<40,
                  ["fromTop":fromTop])
        let before=pdfClip.bounds.origin,zh=field()?.visibleRect.origin ?? .zero,transitions=state.transitions
        settle(0.95)
        let after=pdfClip.bounds.origin,zhAfter=field()?.visibleRect.origin ?? .zero
        try check("no-feedback-loop-or-fabricated-selection",hypot(before.x-after.x,before.y-after.y)<2 &&
                  hypot(zh.x-zhAfter.x,zh.y-zhAfter.y)<2 && state.transitions==transitions &&
                  field()?.selectedRange().length==0 && (pdf.highlightedSelections?.isEmpty ?? true),
                  ["pdfDrift":hypot(before.x-after.x,before.y-after.y),"chineseDrift":hypot(zh.x-zhAfter.x,zh.y-zhAfter.y)])
        guard results.allSatisfy({$0["passed"] as? Bool == true}) else {throw Failure("See wheel-review.json")}
    }
}
