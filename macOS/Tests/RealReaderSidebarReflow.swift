import AppKit
import ApplicationServices
import PDFKit
import SwiftUI

/// Replays a Chinese text selection through the entire normal workspace and its actual scroll views.
/// Its read-only input is copied from an installed collection into an isolated offline data root.
@MainActor enum RealReaderSidebarReflow {
    private final class OffscreenWindow:NSWindow {
        override func constrainFrameRect(_ frameRect:NSRect,to screen:NSScreen?)->NSRect{frameRect}
    }
    private typealias Record = [String:Any]
    private struct Issue:LocalizedError {
        let errorDescription:String?
        init(_ message:String){errorDescription=message}
    }
    static func run(archive:URL,output:URL) throws {
        let meta=(try JSONSerialization.jsonObject(with:Data(contentsOf:archive.appendingPathComponent("source.json")))) as? Record ?? [:]
        let env=ProcessInfo.processInfo.environment
        let restoration=env["NEXO_READER_RESTORE_PHASE"]
        if let restoration,!(["chat","database","quit","cold"].contains(restoration)){throw Issue("Unknown restoration phase.")}
        let data=archive.appendingPathComponent("data")
        guard env["VOLTF_NATIVE_DATA"]==data.path else{throw Issue("The isolated fixture must be the active data root.")}
        NSApp.finishLaunching()
        let application=AXUIElementCreateApplication(getpid())
        _=AXUIElementSetAttributeValue(application,"AXManualAccessibility" as CFString,kCFBooleanTrue)
        _=AXUIElementSetAttributeValue(application,"AXEnhancedUserInterface" as CFString,kCFBooleanTrue)
        let model=WorkspaceModel()
        defer{model.bridge?.stop(waitForExit:true)}
        let domain=restoration == nil ? "studio.nexo.tests.reader-sidebar."+UUID().uuidString : meta.string("defaultsDomain")
        guard domain.hasPrefix("studio.nexo.tests.") else{throw Issue("Invalid isolated defaults domain")}
        let defaults=UserDefaults(suiteName:domain)!
        if restoration == nil{defaults.set(true,forKey:"literatureCollectionsCollapsed")}
        for key in ["workspaceSidebarWidth","literatureDetailWidth"] {
            if let preference=meta[key] as? NSNumber {defaults.set(preference,forKey:key)}
        }
        defer{if restoration != "quit"{defaults.removePersistentDomain(forName:domain)}}
        var reading:LiteratureBrowsingPosition?
        let workspace=WorkspaceView().environmentObject(model).defaultAppStorage(defaults)
            .onPreferenceChange(ResearchLocationKey.self){ value in
                if case .literature(let position)=value{reading=position}else{reading=nil}
            }
        let host=NSHostingView(rootView:workspace)
        let width=Double(env["NEXO_TEST_WINDOW_WIDTH"] ?? "") ?? 1129
        let height=Double(env["NEXO_TEST_WINDOW_HEIGHT"] ?? "") ?? 780
        let window=OffscreenWindow(contentRect:NSRect(x:-15000,y:-15000,width:width,height:height),
            styleMask:[.titled,.closable,.resizable,.miniaturizable,.fullSizeContentView],backing:.buffered,defer:false)
        window.titleVisibility = .hidden;window.titlebarAppearsTransparent=true
        window.isReleasedWhenClosed=false;window.contentView=host
        window.orderBack(nil);window.setFrameOrigin(NSPoint(x:-15000,y:-15000))
        defer{window.orderOut(nil);window.contentView=nil;window.close()}
        func pump(_ interval:TimeInterval){
            let end=Date(timeIntervalSinceNow:interval)
            while Date()<end{host.layoutSubtreeIfNeeded();RunLoop.current.run(until:Date(timeIntervalSinceNow:0.008))}
        }
        func wait(_ test:()->Bool,seconds:TimeInterval=6)->Bool{
            let end=Date(timeIntervalSinceNow:seconds)
            repeat{pump(0.025);if test(){return true}}while Date()<end
            return false
        }
        func walk<T:NSView>(_ root:NSView,_ type:T.Type)->T?{
            if let found=root as? T{return found}
            return root.subviews.lazy.compactMap{walk($0,type)}.first
        }
        func attr(_ node:NSObject,_ key:String)->AnyObject?{
            let selector=NSSelectorFromString(key)
            return node.responds(to:selector) ? node.perform(selector)?.takeUnretainedValue() : nil
        }
        func labels(_ node:NSObject)->[String]{
            ["accessibilityLabel","accessibilityTitle","accessibilityValue","accessibilityHelp"].compactMap{attr(node,$0) as? String}
        }
        func find(_ predicate:(NSObject)->Bool)->NSObject?{
            var visited=Set<ObjectIdentifier>()
            func descend(_ node:NSObject,_ depth:Int)->NSObject?{
                guard depth<32,visited.insert(ObjectIdentifier(node)).inserted else{return nil}
                if predicate(node){return node}
                for child in attr(node,"accessibilityChildren") as? [NSObject] ?? []{
                    if let found=descend(child,depth+1){return found}
                }
                return nil
            }
            return descend(host,0)
        }
        let perform=NSSelectorFromString("accessibilityPerformPress")
        func press(_ text:String,contains:Bool=false)->Bool{
            guard let node=find({node in
                let role=attr(node,"accessibilityRole") as? String
                return (role=="AXButton" || role=="AXRadioButton" || role=="AXRow") &&
                    labels(node).contains(where:{contains ? $0.contains(text) : $0==text}) && node.responds(to:perform)
            }) else{return false}
            typealias Action = @convention(c)(NSObject,Selector)->Bool
            return unsafeBitCast(node.method(for:perform),to:Action.self)(node,perform)
        }
        func has(_ title:String)->Bool{find({labels($0).contains(title)}) != nil}
        func pdf()->LiteratureReadingPDFView?{walk(host,LiteraturePDFPreview.PreviewView.self)?.pdf}
        func field()->SelectableTranslation.TextView?{walk(host,SelectableTranslation.TextView.self)}
        var checks=[Record](),snapshots=[Record](),events=[Record](),tokens=[NSObjectProtocol]()
        defer{tokens.forEach{NotificationCenter.default.removeObserver($0)}}
        let started=Date()
        func write()throws {
            let result:Record=["checks":checks,"snapshots":snapshots,"events":events,"passed":checks.filter{$0["passed"] as? Bool == true}.count,
                               "total":checks.count,"window":NSStringFromRect(window.frame),"host":NSStringFromRect(host.bounds),"pid":getpid()]
            try JSONSerialization.data(withJSONObject:result,options:[.prettyPrinted,.sortedKeys])
                .write(to:output.appendingPathComponent(restoration.map{"reader-restore-"+$0+".json"} ?? "sidebar-reflow.json"),options:.atomic)
        }
        func check(_ name:String,_ passed:Bool){
            checks.append(["case":name,"passed":passed])
            try? write();print((passed ? "PASS " : "FAIL ")+name)
        }
        func require(_ name:String,_ test:Bool)throws{
            check(name,test)
            if !test{
                var nodes=[String]()
                _=find({node in
                    let values=labels(node).filter{!$0.isEmpty}.map{String($0.prefix(150))}
                    if !values.isEmpty && nodes.count<90{nodes.append((attr(node,"accessibilityRole") as? String ?? "")+" · "+values.joined(separator:" / "))}
                    return false
                })
                let info:Record=["case":name,"startupIssue":model.startupIssue ?? "","nodes":nodes]
                try JSONSerialization.data(withJSONObject:info,options:[.prettyPrinted]).write(to:output.appendingPathComponent("entry-diagnostic.json"),options:.atomic)
                throw Issue(name)
            }
        }
        var priorPDF:PDFView?,priorField:NSTextView?,stage="launch"
        func state(_ view:LiteratureReadingPDFView)->Record{
            let clip=view.documentView?.enclosingScrollView?.contentView,visible=view.paperViewport
            let doc=view.document
            func page(_ p:PDFPage?)->Int{guard let doc,let p else{return 0};return doc.index(for:p)+1}
            let point=CGPoint(x:visible.minX+visible.width*0.30,
                              y:view.isFlipped ? visible.minY+visible.height*0.24 : visible.maxY-visible.height*0.24)
            let marked=view.highlightedSelections?.first
            var glyph=CGRect.zero,physicalRange=""
            if let p=marked?.pages.first,let mark=marked {
                glyph=view.convert(mark.bounds(for:p),from:p)
                if mark.numberOfTextRanges(on:p)>0{physicalRange=NSStringFromRange(mark.range(at:0,on:p))}
            }
            let height=clip?.documentView?.bounds.height ?? 0,clipped=clip?.bounds.height ?? 0
            let intersection=glyph.intersection(visible)
            return ["physicalCurrentPage":page(view.currentPage),"readingLinePage":page(view.page(for:point,nearest:true)),
                "readingPagePrioritizingSelection":page(view.visibleReadingPage),"markedPage":page(marked?.pages.first),
                "markedText":marked?.string ?? "","markedRange":physicalRange,"markRect":NSStringFromRect(glyph),
                "markVisible":!intersection.isNull && intersection.width>=glyph.width-1 && intersection.height>=glyph.height-1,
                "clip":NSStringFromRect(clip?.bounds ?? .zero),"viewport":NSStringFromRect(visible),
                "scrollValue":height>clipped ? (clip?.bounds.minY ?? 0)/(height-clipped) : 0,
                "autoScales":view.autoScales,"scale":view.scaleFactor,"reflow":view.isKeepingPosition]
        }
        func snapshot(_ name:String)->Record {
            var item=pdf().map(state) ?? [:]
            let text=field(),range=text?.selectedRange() ?? NSRange(location:0,length:0)
            let selection=text.flatMap{NSMaxRange(range)<=($0.string as NSString).length ? ($0.string as NSString).substring(with:range) : nil}
            item["stage"]=name;item["selectedTranslation"]=selection ?? "";item["selectedRange"]=NSStringFromRange(range)
            item["translationPrefix"]=String((text?.string ?? "").prefix(52))
            item["page6Translation"]=text?.string.contains("89.1%") ?? false
            item["page6Header"]=has("6 / 11");item["page7Header"]=has("7 / 11")
            item["samePaperView"]=priorPDF.map{$0===pdf()} ?? false
            item["sameTranslationView"]=priorField.map{$0===text} ?? false
            item["sidebarCollapsed"]=has("展开集合侧栏")
            snapshots.append(item);try? write();return item
        }
        func preserved(_ item:Record)->Bool{
            item["page6Header"] as? Bool==true && item["page6Translation"] as? Bool==true &&
            item.string("selectedTranslation")=="89.1%" && item.string("markedText")=="89.1%" &&
            item.int("markedPage")==6 && item["markVisible"] as? Bool==true &&
            item["samePaperView"] as? Bool==true && item["sameTranslationView"] as? Bool==true
        }
        func verifyReading(_ step:String){
            let actualPDF=pdf(),document=actualPDF?.document
            let physical=actualPDF?.visibleReadingPage.flatMap{page in document.map{$0.index(for:page)+1}} ?? 0
            let sameCollection=reading?.collectionID==meta.string("project")
            let sameDocument=reading?.reading.documentID==meta.string("document") && document?.documentURL?.lastPathComponent==meta.string("pdfSHA")+".pdf"
            let sameRevision=reading?.reading.indexRevision==meta.string("revision")
            let samePage=reading?.reading.page==6 && has("6 / 11") && physical==6
            let sameTranslation=field()?.string.contains("89.1%")==true
            let collapsed=has("展开集合侧栏")
            let details:Record=["stage":step,"collection":reading?.collectionID ?? "","document":reading?.reading.documentID ?? "",
                "revision":reading?.reading.indexRevision ?? "","reportedPage":reading?.reading.page ?? 0,"physicalPage":physical,
                "pdfFilename":document?.documentURL?.lastPathComponent ?? "","bilingualPage6":sameTranslation,"sidebarCollapsed":collapsed]
            snapshots.append(details)
            for (label,valid) in [("collection",sameCollection),("document",sameDocument),("revision",sameRevision),
                                  ("physical-page",samePage),("bilingual",sameTranslation),("collapsed-sidebar",collapsed)] {
                check(step+"-"+label,valid)
            }
        }
        func settleRestoredPage(){
            // The empty library can briefly appear before the paper and cached translation load.
            let start=Date()
            let loaded=wait({field()?.string.contains("89.1%")==true},seconds:5)
            events.append(["event":"cached-translation-ready","ready":loaded,"elapsedMs":Int(Date().timeIntervalSince(start)*1000)])
            pump(0.1)
        }
        func verifyStoredRevision() {
            let path=data.appendingPathComponent("literature/reading-position.json")
            let saved=(try? Data(contentsOf:path)).flatMap{try? JSONSerialization.jsonObject(with:$0) as? Record}
            let item=saved?.object("collections").object(meta.string("project")) ?? [:]
            events.append(["event":"persisted-bookmark","collection":saved?.string("collectionID") ?? "",
                           "document":item.string("documentID"),"page":item.int("page"),
                           "bilingual":item["bilingual"] as? Bool ?? false,"indexRevision":item.string("indexRevision")])
            check("physically-verified-revision-on-disk",item.string("indexRevision")==meta.string("revision"))
        }
        try require("workspace-chat-started-offline",wait({model.bridge != nil && !model.starting && model.startupIssue==nil &&
            model.section == .chat && model.settings.string("networkMode")=="offline"},seconds:18))
        try require("open-library-from-chat",press("文献库"))
        if restoration=="cold"{
            settleRestoredPage();verifyReading("reopened");verifyStoredRevision()
            try saveReaderView(host,to:output.appendingPathComponent("reopened.png"))
            if checks.contains(where:{$0["passed"] as? Bool != true}){throw Issue("Cold reading position was not restored")}
            return
        }
        if restoration != nil {
            try require("different-default-collection",wait({reading?.collectionID==meta.string("controlCollection")}))
            if has("展开集合侧栏"){try require("show-collections-for-explicit-selection",press("展开集合侧栏"))}
            try require("explicit-Qian-collection",wait({press(meta.string("collection"),contains:true)}) && wait({reading?.collectionID==meta.string("project")}))
            try require("user-collapses-collection",press("收起集合侧栏"))
        }
        try require("collection-initially-collapsed",wait({has("展开集合侧栏")}))
        try require("offscreen-window-inactive",!window.isKeyWindow && NSScreen.screens.allSatisfy{!$0.frame.intersects(window.frame)})
        // Virtualized SwiftUI List rows can be absent from an offscreen AX tree.
        // The native row index was independently frozen from the same visible collection order.
        let row=meta.int("row"),order=meta["visibleOrder"] as? [String] ?? []
        try require("source-collection-row-order",row>=0 && row<order.count && order[row]==meta.string("document"))
        let rowAction=wait({
            if press(meta.string("title"),contains:true){return true}
            guard let table=walk(host,NSTableView.self),table.numberOfRows==order.count else{return false}
            table.scrollRowToVisible(row)
            table.selectRowIndexes(IndexSet(integer:row),byExtendingSelection:false)
            return table.selectedRow==row
        })
        try require("open-Qian-printed-title-from-list",rowAction)
        try require("open-original-page-1",wait({pdf()?.document?.pageCount==11 && has("1 / 11")}))
        try require("opened-PDF-matches-record",pdf()?.document?.documentURL?.lastPathComponent==meta.string("pdfSHA")+".pdf")
        for p in 2...6{
            try require("original-toolbar-next-\(p)",press("下一页") && wait({has("\(p) / 11") && pdf()?.document != nil}))
            pump(0.12)
        }
        try require("bilingual-after-page-six",press("中英对照阅读") && wait({field()?.string.contains("89.1%")==true}))
        if let restoration{
            pump(0.4);verifyReading("initial")
            if restoration=="quit"{
                #if NEXO_RESTORATION_TESTS
                let delegate=AppDelegate()
                delegate.model=model;delegate.attach(window);NSApp.delegate=delegate
                check("request-normal-AppKit-termination-while-reading",model.section == .literature && model.notebook.dirty==false && !model.notebook.busy)
                try write();defaults.synchronize()
                withExtendedLifetime(delegate){NSApp.terminate(nil)}
                throw Issue("Normal AppKit quit did not exit the process.")
                #else
                throw Issue("Compile the native app delegate for the quit regression.")
                #endif
            }
            if restoration=="database"{
                try require("visit-native-database-hub",press("数据库") && wait({model.section == .research}))
                // The hub's Manage Data destination uses this workspace navigation controller.
                model.openResearchDestination(.database)
                try require("visit-native-database-detail",wait({model.section == .database && pdf()==nil}))
            } else {
                try require("visit-chat",press("聊天") && wait({model.section == .chat && pdf()==nil}))
            }
            try require("return-through-library-button",press("文献库"))
            settleRestoredPage();verifyReading("returned")
            try saveReaderView(host,to:output.appendingPathComponent("returned-"+restoration+".png"))
            if checks.contains(where:{$0["passed"] as? Bool != true}){throw Issue("Within-process reading position was not restored")}
            return
        }
        guard let form=field(),let native=pdf(),let clip=native.documentView?.enclosingScrollView?.contentView else{throw Issue("Mounted views unavailable")}
        priorPDF=native;priorField=form
        let names:[(Notification.Name,AnyObject)]=[(NSView.boundsDidChangeNotification,clip),(.PDFViewPageChanged,native),
            (.PDFViewScaleChanged,native),(NSTextView.didChangeSelectionNotification,form)]
        for (key,object) in names {
            tokens.append(NotificationCenter.default.addObserver(forName:key,object:object,queue:.main){_ in
                MainActor.assumeIsolated {
                    var values=state(native);values["phase"]=stage;values["event"]=key.rawValue
                    values["t"]=Date().timeIntervalSince(started);events.append(values)
                }
            })
        }
        pump(0.3);stage="before-selection"
        _=snapshot(stage)
        try require("default-pdf-auto-scales",native.autoScales)
        let range=(form.string as NSString).range(of:"89.1%",options:.literal)
        try require("unique-cached-Chinese-quantity",range.location != NSNotFound && form.string.components(separatedBy:"89.1%").count==2)
        stage="select-chinese"
        form.setAccessibilitySelectedTextRange(range)
        pump(0.3)
        check("AX-Chinese-before-toggle",preserved(snapshot("selected")))
        stage="expand"
        try require("expand-action",press("展开集合侧栏"))
        for (label,duration) in [("frame",0.02),("reflow",0.09),("settled",0.55)]{
            pump(duration);let status=snapshot("expanded-"+label)
            if label=="settled"{check("expand-keeps-page-and-both-selections",preserved(status) && has("收起集合侧栏"))}
        }
        try saveReaderView(host,to:output.appendingPathComponent("after-expand.png"))
        stage="collapse"
        try require("collapse-action",press("收起集合侧栏"))
        pump(0.68);check("collapse-keeps-page-and-both-selections",preserved(snapshot("collapsed")) && has("展开集合侧栏"))
        try saveReaderView(host,to:output.appendingPathComponent("after-collapse.png"))
        stage="explicit-next"
        let forward=press("下一页") && wait({has("7 / 11") && field()?.string.isEmpty==false && field()?.string.contains("89.1%")==false})
        let seventh=snapshot("explicit-next")
        check("explicit-next-releases-selected-page",forward && seventh.string("markedText").isEmpty && seventh.string("selectedTranslation").isEmpty)
        try write()
        if checks.contains(where:{$0["passed"] as? Bool != true}){throw Issue("Reader sidebar replay failed; see sidebar-reflow.json.")}
    }
}
