import AppKit
import ApplicationServices
import PDFKit
import SwiftUI

/// Exercises the normal PDFKit clip view and both native reader panes without ordering
/// a window on screen. The data are snapshots of previously translated Zotero articles.
@MainActor enum RealLiteratureScrollPresentation {
    private typealias Object = [String: Any]
    private final class State: ObservableObject {
        let path: String
        let projectID: String
        let documentID: String
        let revision: String
        let pages: [Int: [ReadingUnit]]
        @Published var page = 1
        @Published var viewport: LiteraturePDFPreview.Viewport?
        @Published var selection: LiteraturePDFPreview.Selection?
        @Published var target: LiteraturePDFPreview.Target?
        var viewportEvents = 0
        var targetEvents = 0

        init(_ document: Object, ids: Object) {
            path = document.string("path")
            projectID = ids.string("projectId")
            documentID = ids.string("documentId")
            revision = ids.string("indexRevision")
            pages = document.object("pages").reduce(into: [:]) { result, element in
                if let page = Int(element.key), let rows = element.value as? [Object] {
                    result[page] = rows.map(ReadingUnit.init)
                }
            }
        }
    }
    private struct Screen: View {
        @ObservedObject var state: State
        var body: some View {
            HStack(spacing: 0) {
                LiteraturePDFPreview(path: state.path, page: 1, target: state.target,
                    onSelectionChanged: { state.selection = $0 },
                    onVisiblePageChanged: { state.page = $0 },
                    onViewportChanged: { value in
                        state.viewport = value
                        state.page = value.page
                        state.viewportEvents += 1
                    })
                Divider()
                LiteratureBilingualReader(project:state.projectID,document:state.documentID,page:state.page,
                    revision:state.revision,pdfSelection:state.selection,viewport:state.viewport,
                    locate: { state.targetEvents += 1; state.target = $0 })
                    .frame(width: 322)
            }
        }
    }
    private static func read(_ url: URL) throws -> Object {
        guard let value = try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? Object else {
            throw CocoaError(.fileReadCorruptFile)
        }
        return value
    }
    private static func child<T:NSView>(_ view:NSView,_ type:T.Type) -> T? {
        if let found = view as? T { return found }
        return view.subviews.lazy.compactMap { child($0, type) }.first
    }
    private static func settle(_ host:NSView, _ seconds:TimeInterval = 0.45) {
        let limit = Date(timeIntervalSinceNow: seconds)
        while Date() < limit {
            host.layoutSubtreeIfNeeded()
            RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.014))
        }
    }
    private static func stringRect(_ string: String, in field: NSTextView) -> CGRect? {
        guard let layout=field.layoutManager, let container=field.textContainer else {return nil}
        let range=(field.string as NSString).range(of:string, options:.literal)
        guard !string.isEmpty, range.location != NSNotFound else {return nil}
        let glyphs=layout.glyphRange(forCharacterRange:range, actualCharacterRange:nil)
        return layout.boundingRect(forGlyphRange:glyphs,in:container)
            .offsetBy(dx:field.textContainerOrigin.x,dy:field.textContainerOrigin.y)
    }
    private static func font(of text:String, in field:NSTextView) -> NSFont? {
        let range=(field.string as NSString).range(of:text,options:.literal)
        guard range.location != NSNotFound else{return nil}
        return field.textStorage?.attribute(.font,at:range.location,effectiveRange:nil) as? NSFont
    }
    private static func typeStyle(_ text:String, in field:NSTextView) -> String? {
        let range=(field.string as NSString).range(of:text,options:.literal)
        guard range.location != NSNotFound, let store=field.textStorage, let font=font(of:text,in:field) else{return nil}
        let color=store.attribute(.foregroundColor,at:range.location,effectiveRange:nil) as? NSColor
        let spacing=store.attribute(.paragraphStyle,at:range.location,effectiveRange:nil) as? NSParagraphStyle
        return [font.fontName,String(Double(font.pointSize)),color?.description ?? "",
                String(Double(spacing?.headIndent ?? 0)),String(Double(spacing?.paragraphSpacingBefore ?? 0))].joined(separator:" ")
    }
    private static func scroll(_ pdf:PDFView, clip:NSClipView, page:PDFPage, point:CGPoint, fraction:CGFloat) {
        let inClip = clip.convert(pdf.convert(point, from:page), from:pdf)
        var destination = clip.bounds
        destination.origin = CGPoint(x:inClip.x - destination.width*0.5,
            y:inClip.y - destination.height*(clip.isFlipped ? fraction : 1-fraction))
        clip.scroll(to:clip.constrainBoundsRect(destination).origin)
        clip.enclosingScrollView?.reflectScrolledClipView(clip)
    }
    private static func accessible(_ text:String,in host:NSView) -> NSObject? {
        func attribute(_ element:NSObject,_ name:String) -> AnyObject? {
            let selector=NSSelectorFromString(name)
            return element.responds(to:selector) ? element.perform(selector)?.takeUnretainedValue() : nil
        }
        var visited=Set<ObjectIdentifier>()
        func find(_ element:NSObject,depth:Int) -> NSObject? {
            guard depth<22,visited.insert(ObjectIdentifier(element)).inserted else{return nil}
            if ["accessibilityLabel","accessibilityTitle","accessibilityValue","accessibilityHelp"].contains(where:{
                attribute(element,$0) as? String==text
            }) {return element}
            let children=attribute(element,"accessibilityChildren") as? [NSObject] ?? []
            for child in children {
                if let match=find(child,depth:depth+1) {return match}
            }
            return nil
        }
        return find(host,depth:0)
    }
    private static func toggleFollowing(in host:NSView) -> Bool {
        let selector=NSSelectorFromString("accessibilityPerformPress")
        guard let button=accessible("同步滚动原文与译文",in:host),button.responds(to:selector) else{return false}
        typealias Action = @convention(c) (NSObject,Selector) -> Bool
        return unsafeBitCast(button.method(for:selector),to:Action.self)(button,selector)
    }
    static func run(fixtures: URL, output: URL) throws {
        NSApp.finishLaunching()
        let ownApplication=AXUIElementCreateApplication(getpid())
        _=AXUIElementSetAttributeValue(ownApplication,"AXManualAccessibility" as CFString,kCFBooleanTrue)
        _=AXUIElementSetAttributeValue(ownApplication,"AXEnhancedUserInterface" as CFString,kCFBooleanTrue)
        if let data = ProcessInfo.processInfo.environment["NEXO_COLLECTION_SIDEBAR_DATA"] {
            try collectionSidebar(fixtures:fixtures,dataRoot:URL(fileURLWithPath:data),output:output)
            return
        }
        let papers=try read(fixtures.appendingPathComponent("scroll-fixture.json"))
        let gold=try read(fixtures.appendingPathComponent("scroll-gold.json"))
        let core=try read(fixtures.appendingPathComponent("core-fixture.json"))
        let scratch=fixtures.appendingPathComponent("core-data")
        let bridge=try CoreBridge(root:URL(fileURLWithPath:FileManager.default.currentDirectoryPath),
            dataRoot:scratch,workflowDirectory:scratch.appendingPathComponent("workflows"))
        defer{bridge.stop(waitForExit:true)}
        let model=WorkspaceModel()
        model.settings=["networkMode":"offline"]
        model.bridge=bridge
        var checks=[Object]()
        func check(_ name:String, _ okay:Bool, _ detail:Object=[:]) {
            checks.append(detail.merging(["case":name,"passed":okay]) { _,v in v })
            print("\(okay ? "PASS":"FAIL") \(name)")
        }
        for (key, allowed) in (gold.object("roleGold") as? [String:[String]] ?? [:]).sorted(by:{$0.key<$1.key}) {
            let parts=key.components(separatedBy:":")
            let rows=papers.object(parts[0]).object("pages").objects(parts[1])
            let role=rows.first(where:{$0.string("id")==parts[2]})?.string("role") ?? ""
            check("role-"+key, allowed.contains(role), ["actual":role,"expected":allowed])
        }
        for paper in ["horwath","qian"] {
            let state=State(papers.object(paper),ids:core.object("ids").object(paper))
            let host=NSHostingView(rootView:Screen(state:state).environmentObject(model).frame(width:940,height:440))
            let window=NSWindow(contentRect:NSRect(x:-16000,y:-16000,width:940,height:440),
                styleMask:.borderless,backing:.buffered,defer:false)
            window.isReleasedWhenClosed=false
            window.contentView=host
            window.orderBack(nil)
            window.setFrameOrigin(NSPoint(x:-16000,y:-16000))
            defer{window.orderOut(nil);window.contentView=nil;window.close()}
            let deadline=Date(timeIntervalSinceNow:8)
            while child(host,LiteraturePDFPreview.PreviewView.self)?.pdf.document==nil && Date()<deadline {settle(host,0.08)}
            guard let pdf=child(host,LiteraturePDFPreview.PreviewView.self)?.pdf,
                  let clip=pdf.documentView?.enclosingScrollView?.contentView, let document=pdf.document,
                  let first=document.page(at:0) else{throw CocoaError(.fileReadCorruptFile)}
            pdf.autoScales=false;pdf.scaleFactor=2.6
            while child(host,SelectableTranslation.TextView.self)==nil && Date()<deadline {settle(host,0.04)}
            settle(host)
            var rawEvents=0
            clip.postsBoundsChangedNotifications=true
            let observation=NotificationCenter.default.addObserver(forName:NSView.boundsDidChangeNotification,object:clip,queue:.main){_ in rawEvents += 1}
            defer{NotificationCenter.default.removeObserver(observation)}
            if paper=="qian" {
                guard let sixth=document.page(at:5) else{throw CocoaError(.fileReadCorruptFile)}
                if let field=child(host,SelectableTranslation.TextView.self),let rows=state.pages[1],
                   let by=rows.first(where:{$0.id=="0-2"}),let abstract=rows.first(where:{$0.id=="0-6"}),
                   let authorStyle=typeStyle(by.translation,in:field),let abstractStyle=typeStyle(abstract.translation,in:field) {
                    check("native-byline-and-abstract",authorStyle != abstractStyle,["byline":authorStyle,"abstract":abstractStyle])
                    try saveReaderView(host,to:output.appendingPathComponent("qian-structured-first.png"))
                } else {check("native-byline-and-abstract",false)}
                let retained=child(host,SelectableTranslation.TextView.self)?.string ?? ""
                let paused=toggleFollowing(in:host)
                settle(host,0.22)
                if let fifth=document.page(at:4) {
                    scroll(pdf,clip:clip,page:fifth,point:CGPoint(x:220,y:360),fraction:0.25)
                    settle(host,0.5)
                    check("physical-adjacent-page-5",state.page==5 && state.viewport?.page==5)
                }
                let start=rawEvents
                let evidence="89.1%"
                let range=(sixth.string! as NSString).range(of:evidence)
                guard let point=sixth.selection(for:range)?.bounds(for:sixth) else{throw CocoaError(.fileReadCorruptFile)}
                scroll(pdf,clip:clip,page:sixth,point:CGPoint(x:point.midX,y:point.midY),fraction:0.25)
                settle(host,0.8)
                let pausedText=child(host,SelectableTranslation.TextView.self)?.string ?? ""
                check("pause-across-pages",paused && state.page==6 && !retained.isEmpty && pausedText==retained && !pausedText.contains(evidence),
                    ["actionPerformed":paused,"physicalPage":state.page,"sameTranslation":pausedText==retained])
                let resumed=toggleFollowing(in:host)
                let resumedAt=Date(),resumeDeadline=Date(timeIntervalSinceNow:2)
                while child(host,SelectableTranslation.TextView.self)?.string.contains(evidence) != true && Date()<resumeDeadline {settle(host,0.02)}
                let resumeMs=Int(Date().timeIntervalSince(resumedAt)*1000)
                let right=child(host,SelectableTranslation.TextView.self)
                let row=state.pages[6]!.first(where:{$0.translation.contains(evidence)})
                check("resume-reads-current-cached-page",resumed && right?.string.contains(evidence)==true && state.page==6,
                    ["actionPerformed":resumed,"millisecondsToCachedText":resumeMs,"physicalPage":state.page])
                check("scroll-page-5-to-6",state.page==6 && state.viewport?.page==6 && rawEvents>start &&
                    row.map{right?.string.contains($0.translation)==true}==true,
                    ["physicalPage":state.page,"anchorPage":state.viewport?.page ?? 0,"rawEvents":rawEvents-start])
                if let right,let row,let rect=stringRect(row.translation,in:right) {
                    check("page-6-capacity-region",right.visibleRect.intersects(rect),
                        ["view":NSStringFromRect(right.visibleRect),"text":NSStringFromRect(rect),"anchor":state.viewport?.character ?? -1])
                } else {check("page-6-capacity-region",false)}
                if let right,let rows=state.pages[6] {
                    let payload=papers.object("qian").object("pages").objects("6")
                    let caption=payload.first(where:{$0.string("role")=="caption"}).flatMap{r in rows.first(where:{$0.id==r.string("id")})}
                    if let caption,let row,let capStyle=typeStyle(caption.translation,in:right),let bodyStyle=typeStyle(row.translation,in:right) {
                        check("native-caption-and-body",capStyle != bodyStyle,["caption":capStyle,"body":bodyStyle])
                    } else {check("native-caption-and-body",false)}
                }
                try saveReaderView(host,to:output.appendingPathComponent("qian-page-6.png"))
                if let right,right.string.contains(evidence),let finalPage=document.page(at:10) {
                    let selected=(right.string as NSString).range(of:evidence)
                    right.setSelectedRange(selected)
                    settle(host,0.35)
                    let hadHighlight=pdf.highlightedSelections?.contains(where:{$0.pages.contains(sixth)})==true
                    scroll(pdf,clip:clip,page:finalPage,point:CGPoint(x:200,y:510),fraction:0.24)
                    settle(host,0.7)
                    let displayedOnEmpty=pdf.highlightedSelections?.contains(where:{$0.pages.contains(finalPage)})==true
                    let emptyStatus=accessible("此页没有需要翻译的正文。",in:host) != nil
                    check("bibliography-page-clears-translated-selection",hadHighlight && state.page==11 &&
                        child(host,SelectableTranslation.TextView.self)?.string.isEmpty != false && !displayedOnEmpty && emptyStatus,
                        ["previousSelectionOnPage6":hadHighlight,"page":state.page,"highlightOnEmptyPage":displayedOnEmpty,
                         "emptyStatusVisible":emptyStatus,"sourceBodyBatches":core.objects("pages").first(where:{$0.int("page")==11})?.int("batches") ?? -1])
                    try saveReaderView(host,to:output.appendingPathComponent("qian-page-11.png"))
                } else {check("bibliography-page-clears-translated-selection",false)}
                scroll(pdf,clip:clip,page:first,point:CGPoint(x:202,y:604),fraction:0.25)
                settle(host,0.7)
                check("scroll-page-6-to-1",state.page==1 && state.viewport?.page==1 &&
                    child(host,SelectableTranslation.TextView.self)?.string.contains("电化学表面钝化")==true)
                continue
            }
            let ids=gold.objects("horwath")
            for target in gold.objects("samePage") {
                let name=target.string("name"),before=rawEvents,beforeViewport=state.viewportEvents
                let anchorFraction:CGFloat = state.viewport?.viewportFraction ?? 0.25
                scroll(pdf,clip:clip,page:first,point:CGPoint(x:target.int("x"),y:target.int("y")),fraction:anchorFraction)
                settle(host,0.55)
                guard let anchor=state.viewport, let index=anchor.character,
                      let independent=ids.first(where:{$0.int("start")<=index && index<$0.int("end")}),
                      let field=child(host,SelectableTranslation.TextView.self),
                      let unit=state.pages[1]?.first(where:{$0.id==independent.string("id")}),
                      let rect=stringRect(unit.translation,in:field) else {check(name,false,["char":state.viewport?.character ?? -1,"page":state.page,"rawEvents":rawEvents-before]);continue}
                guard let glyph=first.selection(for:NSRange(location:index,length:1))?.bounds(for:first) else {
                    check(name,false,["missingUTF16SourceCharacter":index]);continue
                }
                let pdfVisible=pdf.convert(glyph,from:first).intersects(pdf.visibleRect)
                let area=rect.intersection(field.visibleRect)
                let permitted=target["ids"] as? [String] ?? []
                check(name,rawEvents>before && state.viewportEvents>beforeViewport && anchor.page==1 && pdfVisible &&
                    permitted.contains(unit.id) && !area.isNull && area.height>=8,
                    ["physicalPage":state.page,"sourceChar":index,"unit":unit.id,"expectedRows":permitted,"glyph":NSStringFromRect(glyph),
                     "viewportEvents":state.viewportEvents-beforeViewport,"boundsEvents":rawEvents-before,
                     "viewportFraction":anchor.viewportFraction,"sourceVisible":pdfVisible,"text":NSStringFromRect(rect),"view":NSStringFromRect(field.visibleRect)])
                if name=="right-lower" {
                    try saveReaderView(host,to:output.appendingPathComponent("horwath-right-column.png"))
                    if let term=unit.terms.first,let mark=field.string.range(of:unit.translation),
                       let word=field.string.range(of:term.zh,range:mark) {
                        let selected=NSRange(word,in:field.string),eventBefore=state.targetEvents
                        field.setSelectedRange(selected)
                        settle(host,0.65)
                        let origin=clip.bounds.origin,rightOffset=field.visibleRect.origin,still=rawEvents,calls=state.targetEvents
                        settle(host,0.75)
                        check("manual-chinese-selection-no-loop",field.selectedRange()==selected && state.target?.quote==term.en &&
                            pdf.highlightedSelections?.isEmpty==false && calls-eventBefore==1 && state.targetEvents==calls && abs(clip.bounds.origin.y-origin.y)<2 &&
                            abs(field.visibleRect.origin.y-rightOffset.y)<2 && rawEvents==still,
                            ["targetCalls":calls-eventBefore,"extraScrollEvents":rawEvents-still,"selected":NSStringFromRange(field.selectedRange()),"term":term.zh])
                        if let scrollView=field.enclosingScrollView {
                            let chinese=scrollView.contentView
                            let paused=toggleFollowing(in:host)
                            settle(host,0.15)
                            let prior=chinese.bounds.origin
                            try RealReaderTranslationWheel.wheel(scrollView,by:prior.y>80 ? -65 : 65)
                            settle(host,0.3)
                            let manual=chinese.bounds.origin
                            check("paused-chinese-wheel-leaves-pdf-at-source",paused && abs(manual.y-prior.y)>12 &&
                                abs(clip.bounds.minY-origin.y)<2 && state.targetEvents==calls)
                            let resumed=toggleFollowing(in:host)
                            self.scroll(pdf,clip:clip,page:first,point:CGPoint(x:142,y:405),fraction:0.24)
                            settle(host,0.45)
                            let returnRow=state.pages[1]?.first(where:{$0.id=="0-11"})
                            let returnRect=returnRow.flatMap{stringRect($0.translation,in:field)}
                            check("next-real-pdf-scroll-resumes-following",resumed && returnRect.map{field.visibleRect.intersects($0)}==true &&
                                abs(chinese.bounds.minY-manual.y)>100 && state.targetEvents==calls)
                        }
                    } else {check("manual-chinese-selection-no-loop",false)}
                }
            }
            if let field=child(host,SelectableTranslation.TextView.self),let rows=state.pages[1] {
                func sample(_ id:String) -> NSFont? {rows.first(where:{$0.id==id}).flatMap{font(of:$0.translation,in:field)}}
                let title=sample("0-1"),heading=sample("0-10"),body=sample("0-15")
                let headingBold=heading.map{NSFontManager.shared.traits(of:$0).contains(.boldFontMask) || $0.fontName.lowercased().contains("semibold")} ?? false
                check("native-title-style",(title?.pointSize ?? 0)>(body?.pointSize ?? 50)+1,
                    ["title":title?.fontName ?? "","titlePoints":title?.pointSize ?? 0,"bodyPoints":body?.pointSize ?? 0])
                check("native-heading-style",headingBold || (heading?.pointSize ?? 0)>(body?.pointSize ?? 50),
                    ["heading":heading?.fontName ?? "","headingPoints":heading?.pointSize ?? 0,"regular":body?.fontName ?? ""])
            } else {check("native-title-style",false);check("native-heading-style",false)}
        }
        if let row=papers.object("horwath").object("pages").objects("1").first(where:{$0.string("id")=="0-15"}) {
            var unclassified=row;unclassified["role"]=nil
            let genuine=ReadingUnit(unclassified)
            let host=NSHostingView(rootView:LiteratureBilingualReader.fixture([genuine],locate:{_ in})
                .environmentObject(WorkspaceModel()).frame(width:310,height:240))
            host.frame=NSRect(x:0,y:0,width:310,height:240);settle(host)
            let field=child(host,SelectableTranslation.TextView.self),face=field.flatMap{font(of:genuine.translation,in:$0)}
            let regular=face.map{!NSFontManager.shared.traits(of:$0).contains(.boldFontMask)} ?? false
            check("untagged-real-body",field?.string==genuine.translation && regular,
                ["font":face?.fontName ?? "","points":face?.pointSize ?? 0])
        }
        let pass=checks.filter{$0["passed"] as? Bool == true}.count
        let result:Object=["count":checks.count,"passed":pass,"checks":checks]
        try JSONSerialization.data(withJSONObject:result,options:[.prettyPrinted,.sortedKeys]).write(to:output.appendingPathComponent("scroll-review.json"),options:.atomic)
        if pass != checks.count {throw NSError(domain:"NexoScrollAcceptance",code:1,userInfo:[NSLocalizedDescriptionKey:"Verified \(pass)/\(checks.count) native checks"])}
    }
}

extension RealLiteratureScrollPresentation {
    /// Drive the actual library toolbar around a selected word on a noninitial PDF page.
    /// The caller supplies an isolated offline copy of the existing scroll acceptance data.
    private static func collectionSidebar(fixtures:URL,dataRoot:URL,output:URL) throws {
        let core=try read(fixtures.appendingPathComponent("core-fixture.json"))
        let paper=core.object("ids").object("qian"), collection=paper.string("projectId")
        let bridge=try CoreBridge(root:URL(fileURLWithPath:FileManager.default.currentDirectoryPath),
            dataRoot:dataRoot,workflowDirectory:dataRoot.appendingPathComponent("workflows"))
        defer{bridge.stop(waitForExit:true)}
        let model=WorkspaceModel()
        model.bridge=bridge
        model.settings=["networkMode":"offline"]
        model.literatureReading[collection] = .init(documentID:paper.string("documentId"),page:1,
            chunkID:"",indexRevision:paper.string("indexRevision"),query:"")
        let domain="studio.nexo.tests.collection-sidebar."+UUID().uuidString
        let defaults=UserDefaults(suiteName:domain)!
        defer{defaults.removePersistentDomain(forName:domain)}
        let view=LiteratureLibraryView(projectID:.constant(collection),showArchived:.constant(false),
            projectNavigationPresented:.constant(false)).environmentObject(model).defaultAppStorage(defaults)
        let host=NSHostingView(rootView:view)
        let window=NSWindow(contentRect:NSRect(x:-16000,y:-16000,width:1000,height:590),
            styleMask:.borderless,backing:.buffered,defer:false)
        window.isReleasedWhenClosed=false
        window.contentView=host
        window.orderBack(nil)
        window.setFrameOrigin(NSPoint(x:-16000,y:-16000))
        defer{window.orderOut(nil);window.contentView=nil;window.close()}
        func resize(_ width:Int) {
            window.setContentSize(NSSize(width:width,height:590))
            window.setFrameOrigin(NSPoint(x:-16000,y:-16000))
            settle(host)
        }
        func wait(_ predicate:()->Bool) -> Bool {
            let end=Date(timeIntervalSinceNow:7)
            repeat {settle(host,0.06);if predicate(){return true}} while Date()<end
            return false
        }
        func attr(_ node:NSObject,_ name:String) -> AnyObject? {
            let sel=NSSelectorFromString(name)
            return node.responds(to:sel) ? node.perform(sel)?.takeUnretainedValue() : nil
        }
        func visibleButtons() -> [NSObject] {
            var seen=Set<ObjectIdentifier>()
            func walk(_ node:NSObject,_ depth:Int)->[NSObject] {
                guard depth<26,seen.insert(ObjectIdentifier(node)).inserted else{return []}
                let matched=(attr(node,"accessibilityIdentifier") as? String)=="literature.collectionSidebar"
                let children=attr(node,"accessibilityChildren") as? [NSObject] ?? []
                return (matched ? [node]:[])+children.flatMap{walk($0,depth+1)}
            }
            return walk(host,0)
        }
        func press(_ node:NSObject?) -> Bool {
            let selector=NSSelectorFromString("accessibilityPerformPress")
            guard let node,node.responds(to:selector) else{return false}
            typealias Action = @convention(c) (NSObject,Selector)->Bool
            guard unsafeBitCast(node.method(for:selector),to:Action.self)(node,selector) else{return false}
            settle(host)
            return true
        }
        var results=[Object]()
        func check(_ name:String,_ passed:Bool,_ values:Object=[:]){
            results.append(values.merging(["case":"collection-"+name,"passed":passed]) {_,v in v})
            print((passed ? "PASS ":"FAIL ")+"collection-"+name)
            if let data=try? JSONSerialization.data(withJSONObject:results,options:[.prettyPrinted,.sortedKeys]){
                try? data.write(to:output.appendingPathComponent("collection-trace.json"),options:.atomic)
            }
        }
        func sidebar(_ label:String) -> Bool {
            let nodes=visibleButtons()
            return nodes.count==1 && ["accessibilityLabel","accessibilityTitle","accessibilityHelp"].contains{
                attr(nodes[0],$0) as? String==label
            } && press(nodes[0])
        }
        func chooseView(_ label:String)->Bool {
            if press(accessible(label,in:host)){return true}
            guard let picker=child(host,NSSegmentedControl.self),
                  let segment=(0..<picker.segmentCount).first(where:{picker.label(forSegment:$0)==label}) else{return false}
            picker.selectedSegment=segment
            let sent=picker.sendAction(picker.action,to:picker.target)
            settle(host)
            return sent
        }
        func preview()->PDFView?{child(host,LiteraturePDFPreview.PreviewView.self)?.pdf}
        func hasSidebar()->Bool {child(host,SidebarDividerView.self) != nil}
        func page(_ pdf:PDFView)->Int {
            guard let doc=pdf.document,let current=pdf.currentPage else{return 0}
            return doc.index(for:current)+1
        }
        struct Issue:LocalizedError {let errorDescription:String?;init(_ message:String){errorDescription=message}}
        guard wait({preview()?.document?.pageCount==11}) else{throw Issue("Could not open the isolated Qian PDF in LiteratureLibraryView.")}
        for mode in ["pdf-fit","pdf-zoom","bilingual"] {
            let isBilingual=mode=="bilingual"
            resize(1000)
            if isBilingual {
                // Start this independent reading mode on the same cached physical page even
                // when the preceding assertion found a native PDFKit viewport regression.
                if let previous=preview(),let sixth=previous.document?.page(at:5),let text=sixth.string,
                   let seed=sixth.selection(for:(text as NSString).range(of:"irreversible side reactions",options:.literal)) {
                    previous.go(to:seed)
                    previous.setCurrentSelection(seed,animate:false)
                    _=wait({page(previous)==6})
                }
                let toggle=accessible("中英对照阅读",in:host),pressed=press(toggle)
                let loaded=wait({child(host,SelectableTranslation.TextView.self) != nil})
                let states=["中英对照阅读","阅读 PDF","准备译文…","文献列表","返回原文","正在打开来源…"].filter{accessible($0,in:host) != nil}
                check("bilingual-entry",pressed && loaded,["controlFound":toggle != nil,"pressed":pressed,"translatedPane":loaded,"pdf":preview() != nil,"visibleStates":states])
                guard loaded else{continue}
            }
            guard let pdf=preview(),let doc=pdf.document,let sixth=doc.page(at:5),let text=sixth.string else{throw Issue("Original PDF page 6 unavailable.")}
            let english="irreversible side reactions"
            let expected=(text as NSString).range(of:english,options:.literal)
            guard expected.location != NSNotFound,let selected=sixth.selection(for:expected) else{throw Issue("Printed phrase unavailable on Qian page 6.")}
            pdf.autoScales=mode=="pdf-fit"
            if !pdf.autoScales{pdf.scaleFactor=1.7}
            pdf.go(to:selected)
            pdf.setCurrentSelection(selected,animate:false)
            let initialWidth=pdf.bounds.width
            let form=child(host,SelectableTranslation.TextView.self)
            func paintedChinese()->Bool {
                guard let form,let layout=form.layoutManager else{return false}
                let phrase=(form.string as NSString).range(of:"不可逆副反应")
                return phrase.location != NSNotFound && layout.temporaryAttribute(.backgroundColor,atCharacterIndex:phrase.location,effectiveRange:nil) != nil
            }
            func snapshot()->Object {
                let now=preview(), active=now?.currentSelection
                let range=active?.range(at:0,on:sixth) ?? NSRange(location:NSNotFound,length:0)
                let labels=visibleButtons().map{ button in ["accessibilityLabel","accessibilityTitle","accessibilityHelp"].compactMap{attr(button,$0) as? String} }
                let glyphs=now.map{$0.convert(selected.bounds(for:sixth),from:sixth)} ?? .zero
                var visible=NSRect.zero
                let clip=now?.documentView?.enclosingScrollView?.contentView
                if let now,let clip {
                    // SwiftUI containers may report the full host as "visible" outside this PDF pane.
                    visible=now.bounds.intersection(now.visibleRect).intersection(now.convert(clip.bounds,from:clip))
                }
                let highlightedPage=active?.pages.first.flatMap{p in now?.document?.index(for:p)}.map{$0+1} ?? 0
                let exposed=glyphs.intersection(visible)
                return ["samePDFView":now===pdf,"sameDocument":now?.document===doc,"page":now.map(page) ?? 0,
                    "selectedText":active?.string ?? "","selectedRange":NSStringFromRange(range),"expectedRange":NSStringFromRange(expected),
                    "physicalSelectionPage":highlightedPage,
                    "sameTranslationView":!isBilingual || (form != nil && form===child(host,SelectableTranslation.TextView.self)),
                    "chineseHighlight":paintedChinese(),"pdfWidth":now?.bounds.width ?? 0,"sidebarVisible":hasSidebar(),
                    "selectionVisible":!exposed.isNull && exposed.width>=glyphs.width*0.75 && exposed.height>=glyphs.height*0.75,
                    "glyphRect":NSStringFromRect(glyphs),"viewportRect":NSStringFromRect(visible),
                    "documentClipRect":NSStringFromRect(clip?.bounds ?? .zero),
                    "pdfDocumentViewRect":NSStringFromRect(now?.documentView?.bounds ?? .zero),
                    "sixthPageLabel":accessible("6 / 11",in:host) != nil,"toggleCount":labels.count,
                    "toggleLabels":labels,"hostWidth":host.bounds.width]
            }
            func retained(_ values:Object)->Bool {
                values["samePDFView"] as? Bool==true && values["sameDocument"] as? Bool==true &&
                values.int("physicalSelectionPage")==6 && values["sixthPageLabel"] as? Bool==true &&
                values.string("selectedRange")==NSStringFromRange(expected) &&
                values.string("selectedText")==english && values["sameTranslationView"] as? Bool==true &&
                values["selectionVisible"] as? Bool==true &&
                (!isBilingual || values["chineseHighlight"] as? Bool==true)
            }
            _=wait({page(pdf)==6 && (!isBilingual || paintedChinese())})
            var current=snapshot()
            check(mode+"-initial",retained(current) && hasSidebar() && visibleButtons().count==1,current)
            settle(host,0.65)
            current=snapshot()
            check(mode+"-stationary",retained(current) && hasSidebar(),current)
            let collapsed=sidebar("收起集合侧栏")
            current=snapshot()
            check(mode+"-collapse",collapsed && !hasSidebar() && retained(current) && pdf.bounds.width>initialWidth+85,current)
            resize(785)
            current=snapshot()
            check(mode+"-compact",retained(current) && !hasSidebar() && visibleButtons().isEmpty,current)
            resize(1250)
            current=snapshot()
            check(mode+"-wide",retained(current) && !hasSidebar() && visibleButtons().count==1,current)
            let expanded=sidebar("展开集合侧栏")
            current=snapshot()
            check(mode+"-expand",expanded && retained(current) && hasSidebar() && visibleButtons().count==1,current)
            if mode=="pdf-fit",let clip=pdf.documentView?.enclosingScrollView?.contentView {
                resize(1000)
                pdf.clearSelection()
                let paperBox=sixth.bounds(for:pdf.displayBox)
                scroll(pdf,clip:clip,page:sixth,point:CGPoint(x:paperBox.midX,y:paperBox.midY),fraction:0.24)
                settle(host)
                func readingLineStillOnSix()->Bool {
                    let port=pdf.bounds.intersection(pdf.visibleRect).intersection(pdf.convert(clip.bounds,from:clip))
                    let y=pdf.isFlipped ? port.minY+port.height*0.24 : port.maxY-port.height*0.24
                    guard let visiblePage=pdf.page(for:CGPoint(x:port.midX,y:y),nearest:false) else{return false}
                    return pdf.currentSelection==nil && doc.index(for:visiblePage)==5 && accessible("6 / 11",in:host) != nil
                }
                let start=readingLineStillOnSix(), closed=sidebar("收起集合侧栏")
                check("unselected-collapse",start && closed && readingLineStillOnSix() && !hasSidebar())
                check("unselected-expand",sidebar("展开集合侧栏") && readingLineStillOnSix() && hasSidebar())
            }
            if isBilingual{try saveReaderView(host,to:output.appendingPathComponent("collection-bilingual-restored.png"))}
        }
        let graphChosen=chooseView("关系图")
        func showsGraph()->Bool{accessible("显示整个集合",in:host) != nil && preview()==nil}
        check("graph-open",graphChosen && wait(showsGraph) && hasSidebar())
        check("graph-collapse",sidebar("收起集合侧栏") && showsGraph() && !hasSidebar())
        resize(785)
        let chooser=accessible("Zotero · 表面涂层",in:host) != nil
        check("graph-compact-menu",showsGraph() && chooser && !hasSidebar() && visibleButtons().isEmpty,
            ["collectionMenu":chooser,"graph":showsGraph(),"toggleCount":visibleButtons().count])
        resize(1250)
        check("graph-expand",sidebar("展开集合侧栏") && showsGraph() && hasSidebar())
        let listChosen=chooseView("列表")
        _=wait({child(host,NSTableView.self) != nil})
        check("list-restored",listChosen && !showsGraph() && hasSidebar() && child(host,NSTableView.self) != nil)
        let passed=results.filter{$0["passed"] as? Bool==true}.count
        let report:Object=["count":results.count,"passed":passed,"checks":results]
        try JSONSerialization.data(withJSONObject:report,options:[.prettyPrinted,.sortedKeys])
            .write(to:output.appendingPathComponent("collection-sidebar.json"),options:.atomic)
        if passed != results.count{throw Issue("Verified \(passed)/\(results.count) collection sidebar checks.")}
        // Open a saved, repeated quote in the same full-width reader used by experiment records.
        var evidence:Object?
        let word = "LAF-LCO"
        model.notebook.call = { method,args in try await bridge.call(method,args) }
        Task {
            do {
                let source=try await model.call("literatureSource",["projectId":collection,
                    "documentId":paper.string("documentId"),"indexRevision":paper.string("indexRevision"),"page":6,"includeArchived":true])
                guard let page=PDFDocument(url:URL(fileURLWithPath:source.string("path")))?.page(at:5),
                      let body=page.string else{throw Issue("Missing PDF page")}
                let text=body as NSString
                let first=text.range(of:word)
                guard first.location != NSNotFound else{throw Issue("Missing repeated quote")}
                let second=text.range(of:word,options:[],range:NSRange(location:NSMaxRange(first),length:text.length-NSMaxRange(first)))
                guard let anchor=PDFQuoteLocator.Anchor(text:body,range:second,quote:word) else{throw Issue("Missing second quote")}
                let link:Object = ["projectId":collection,"documentId":paper.string("documentId"),"page":6,
                    "indexRevision":paper.string("indexRevision"),"sha256":source.object("document").string("sha256"),
                    "excerpt":word,"pdfAnchor":anchor.dictionary]
                evidence=try await ResearchEvidenceDraft.sourcePreview(link,in:model.notebook)
            } catch {evidence=["error":error.localizedDescription]}
        }
        guard wait({evidence != nil}),let evidence,evidence["error"]==nil else{throw Issue("Opening pinned citation failed")}
        let evidenceHost=NSHostingView(rootView:LiteratureEvidenceReader(source:evidence).environmentObject(model).defaultAppStorage(defaults))
        window.contentView=evidenceHost
        window.setContentSize(NSSize(width:1250,height:590))
        window.setFrameOrigin(NSPoint(x:-16000,y:-16000))
        func evidencePDF()->LiteraturePDFPreview.PreviewView?{child(evidenceHost,LiteraturePDFPreview.PreviewView.self)}
        func reached(_ target:Int)->Bool{
            guard let pdf=evidencePDF()?.pdf,let current=pdf.currentPage,let document=pdf.document else{return false}
            return document.index(for:current)==target-1
        }
        let expected=evidence.object("pdfAnchor").int("offset")
        func selectedOriginal()->Bool{
            guard let selected=evidencePDF()?.pdf.highlightedSelections?.first,let page=selected.pages.first else{return false}
            return selected.range(at:0,on:page).location==expected
        }
        var geometry:[String:Object]=[:]
        func quoteVisible(_ phase:String)->Bool {
            guard let pdf=evidencePDF()?.pdf,let selected=pdf.highlightedSelections?.first,
                  let line=selected.selectionsByLine().first,let page=line.pages.first,
                  let clip=pdf.documentView?.enclosingScrollView?.contentView else{return false}
            let glyph=pdf.convert(line.bounds(for:page),from:page)
            let viewport=pdf.bounds.intersection(pdf.visibleRect).intersection(pdf.convert(clip.bounds,from:clip))
            let inside=glyph.intersection(viewport)
            let visible = !inside.isNull && inside.width>=glyph.width*0.75 && inside.height>=glyph.height*0.75
            geometry[phase]=["page":(pdf.document?.index(for:page) ?? -1)+1,"offset":selected.range(at:0,on:page).location,
               "text":line.string ?? "","glyph":NSStringFromRect(glyph),"viewport":NSStringFromRect(viewport),"visible":visible]
            return visible
        }
        func evidenceButton(_ label:String)->Bool{press(accessible(label,in:evidenceHost))}
        var checked:[String:Bool]=[:]
        checked["pinned-second-occurrence"]=wait{reached(6) && selectedOriginal()}
        checked["fills-wide-window"]=(evidencePDF()?.bounds.width ?? 0)>=1240
        checked["initial-highlight-in-viewport"]=wait{quoteVisible("initial")}
        try saveReaderView(evidenceHost,to:output.appendingPathComponent("pinned-reader.pdf-view.png"))
        checked["next-page"]=evidenceButton("下一页") && wait{reached(7)}
        checked["next-page-no-old-highlight"]=(evidencePDF()?.pdf.highlightedSelections ?? []).isEmpty
        checked["previous-original-occurrence"]=evidenceButton("上一页") && wait{reached(6) && selectedOriginal()}
        checked["previous-highlight-in-viewport"]=wait{quoteVisible("previous")}
        checked["bilingual-reader"]=evidenceButton("中英对照阅读") && wait{
            (child(evidenceHost,SelectableTranslation.TextView.self)?.string ?? "").contains("不可逆副反应")
        }
        checked["bilingual-uses-same-pdf"]=reached(6) && selectedOriginal()
        checked["bilingual-highlight-in-viewport"]=wait{quoteVisible("bilingual")}
        let splitWidth=evidencePDF()?.bounds.width ?? 0
        checked["bilingual-reserves-translation-space"]=splitWidth>=800 && splitWidth<1000
        try saveReaderView(evidenceHost,to:output.appendingPathComponent("pinned-reader.bilingual-view.png"))
        checked["restore-full-width"]=evidenceButton("中英对照阅读") && wait{(evidencePDF()?.bounds.width ?? 0)>=1240 && selectedOriginal()}
        checked["restored-highlight-in-viewport"]=wait{quoteVisible("restored")}
        try JSONSerialization.data(withJSONObject:geometry,options:[.prettyPrinted,.sortedKeys])
            .write(to:output.appendingPathComponent("frozen-citation-viewport.json"),options:.atomic)
        try JSONSerialization.data(withJSONObject:checked,options:[.prettyPrinted,.sortedKeys])
            .write(to:output.appendingPathComponent("frozen-citation-reader.json"),options:.atomic)
        if checked.values.contains(false){throw Issue("Pinned citation reader failed: "+checked.filter{!$0.value}.map(\.key).joined(separator:", "))}

    }
}
