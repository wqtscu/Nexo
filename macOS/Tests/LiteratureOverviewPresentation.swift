import AppKit
import SwiftUI
import PDFKit
import CoreText

@main struct LiteratureOverviewPresentationTests {
    @MainActor static func main()throws {
        _=NSApplication.shared;NSApp.setActivationPolicy(.prohibited)
        let root=URL(fileURLWithPath:FileManager.default.currentDirectoryPath)
        let out=URL(fileURLWithPath:ProcessInfo.processInfo.environment["NEXO_PRESENTATION_OUTPUT"] ?? root.appendingPathComponent("build/ui/literature-overview").path)
        try FileManager.default.createDirectory(at:out,withIntermediateDirectories:true)
        if let archive=ProcessInfo.processInfo.environment["NEXO_READER_WHEEL_FIXTURES"] {
            do {try RealReaderTranslationWheel.run(fixtures:URL(fileURLWithPath:archive),output:out)}
            catch {FileHandle.standardError.write(Data((error.localizedDescription+"\n").utf8));exit(EXIT_FAILURE)}
            return
        }
        if let archive=ProcessInfo.processInfo.environment["NEXO_READER_SIDEBAR_REFLOW"] {
            do {try RealReaderSidebarReflow.run(archive:URL(fileURLWithPath:archive),output:out)}
            catch {FileHandle.standardError.write(Data((error.localizedDescription+"\n").utf8));exit(EXIT_FAILURE)}
            return
        }
        if let fixtures=ProcessInfo.processInfo.environment["NEXO_READER_SCROLL_FIXTURES"] {
            do {try RealLiteratureScrollPresentation.run(fixtures:URL(fileURLWithPath:fixtures),output:out)}
            catch {FileHandle.standardError.write(Data((error.localizedDescription+"\n").utf8));exit(EXIT_FAILURE)}
            return
        }
        if let manifest = ProcessInfo.processInfo.environment["NEXO_REAL_READER_CASES"] {
            do {
                try RealLiteratureReaderPresentation.run(manifest: URL(fileURLWithPath: manifest), output: out)
            } catch {
                FileHandle.standardError.write(Data((error.localizedDescription + "\n").utf8))
                exit(EXIT_FAILURE)
            }
            return
        }
        func snapshot<V:View>(_ view:V,name:String,width:CGFloat,height:CGFloat) throws {
            let host=NSHostingView(rootView:view.frame(width:width,height:height))
            host.frame=NSRect(x:0,y:0,width:width,height:height)
            for _ in 0..<8 {RunLoop.current.run(until:Date(timeIntervalSinceNow:0.02));host.layoutSubtreeIfNeeded()}
            precondition(abs(host.fittingSize.width-width)<1,"\(name) exceeds viewport")
            let bitmap=host.bitmapImageRepForCachingDisplay(in:host.bounds)!
            host.cacheDisplay(in:host.bounds,to:bitmap)
            try bitmap.representation(using:.png,properties:[:])!.write(to:out.appendingPathComponent(name+".png"))
        }
        let report:[String:Any]=[
            "nodes":[["id":"a","title":"循环条件下的界面重构","doi":"10.1234/center","degree":3,"component":0],["id":"b","title":"Reference electrode calibration","degree":1,"component":0],["id":"c","title":"原位衍射与晶格演变","degree":1,"component":0],["id":"d","title":"Phase mapping across layered cathodes","degree":1,"component":0]],
            "direct":[["from":"a","to":"b"],["from":"a","to":"c"],["from":"d","to":"a"]],
            "referenceCoverage":3,"totalPapers":4
        ]
        let model=WorkspaceModel()
        let realPDF=out.appendingPathComponent("alignment-fixture.pdf")
        let first="The sample was held at 25 C.",second="The foil was held at 60 C."
        var bounds=CGRect(x:0,y:0,width:400,height:240)
        let canvas=CGContext(realPDF as CFURL,mediaBox:&bounds,nil)!
        canvas.beginPDFPage(nil)
        let modelIdentifier="Here, Sensor1234, was used as the detector."
        let reference="Moss, A. Particle geometry. Journal 9,62–66 (1979)."
        for (i,line) in [first,second,modelIdentifier,reference].enumerated() {
            let text=NSAttributedString(string:line,attributes:[.font:NSFont.systemFont(ofSize:14)])
            canvas.textPosition=CGPoint(x:24,y:180-i*26)
            CTLineDraw(CTLineCreateWithAttributedString(text),canvas)
        }
        canvas.endPDFPage();canvas.closePDF()
        let pdf=PDFDocument(url:realPDF)!,page=pdf.page(at:0)!
        precondition(PDFQuoteLocator.readerMatch(page:page,quote:"Here, Sensor12 34, was used as the detector.",context:"")?.isPartial != false)
        precondition(PDFQuoteLocator.readerMatch(page:page,quote:modelIdentifier,context:"")?.isPartial == false)
        let spacedReference="20. Moss, A. Particle geometry. Journal 9,6 2 –66 (1979)."
        precondition(PDFQuoteLocator.readerMatch(page:page,quote:spacedReference,context:"")?.isPartial == false)
        precondition(PDFQuoteLocator.readerMatch(page:page,quote:spacedReference.replacingOccurrences(of:"–66",with:"–68"),context:"")?.isPartial != false)
        let pairs=[ReadingUnit(["id":"a","original":first,"translation":"样品在 25 C 保温。","paragraph":true,"terms":[["en":"held","zh":"保温"]]]),
                   ReadingUnit(["id":"b","original":second,"translation":"箔材在 60 C 保温。","paragraph":true,"terms":[["en":"held","zh":"保温"]]])]
        let original=page.string!,mark=PDFQuoteLocator.readerMatch(page:page,quote:"held",context:second)!
        precondition(!mark.isPartial && mark.selection.string=="held")
        let range=mark.selection.range(at:0,on:page)
        precondition(range==(original as NSString).range(of:"held",options:.backwards))
        let exact=LiteraturePDFPreview.Selection(page:1,text:"held",range:range,pageText:original)
        let translated=TranslatedPage(pairs)
        precondition(translated.originals(for:exact)==[1])
        // In a real two-column paper, PDFKit broke both compound words at the line edge.
        // The drag ended inside the third sentence before its measured capacity.
        let printed="For scalable LAF-\nLCO cells. High-\nvoltage testing followed. Initial CE was 80.2%."
        let bilingual=TranslatedPage([
            ReadingUnit(["id":"u1","original":"For scalable LAF- LCO cells.","translation":"采用可扩展的 LAF-LCO 电池。"]),
            ReadingUnit(["id":"u2","original":"High- voltage testing followed.","translation":"随后进行高压测试。"]),
            ReadingUnit(["id":"u3","original":"Initial CE was 80.2%.","translation":"初始效率为80.2%。","terms":[["en":"Initial CE","zh":"初始效率"]]])
        ])
        let edge=(printed as NSString).range(of:"Initial CE")
        let drag=NSRange(location:0,length:NSMaxRange(edge))
        let pick=LiteraturePDFPreview.Selection(page:1,text:(printed as NSString).substring(with:drag),range:drag,pageText:printed)
        let touched=bilingual.sourceHits(for:pick)
        precondition(touched.map(\.unit)==[0,1,2])
        precondition(bilingual.multiSentenceHighlights(for:pick,hits:touched)==[bilingual.ranges[0],bilingual.ranges[1],bilingual.highlight("初始效率",in:2)])
        let zh=NSUnionRange(bilingual.ranges[0],bilingual.highlight("初始效率",in:2))
        precondition(bilingual.sourceFragments(for:zh).map(\.quote)==[bilingual.units[0].original,bilingual.units[1].original,"Initial CE"])
        let disjoint=LiteraturePDFPreview.Selection(page:1,text:"two separate parts",range:drag,pageText:printed,ranges:[touched[0].range,edge])
        let separate=bilingual.sourceHits(for:disjoint)
        precondition(separate.map(\.unit)==[0,2] && bilingual.multiSentenceHighlights(for:disjoint,hits:separate)==[bilingual.ranges[0],bilingual.highlight("初始效率",in:2)])
        func termUnit(_ original:String) -> ReadingUnit {
            ReadingUnit(["id":"fragment","original":original,"translation":"显微镜","terms":[["en":"microscope","zh":"显微镜"]]])
        }
        let interrupted=termUnit("The microscope is calibrated.")
        func fragmentOwners(_ source:String, _ units:[ReadingUnit]) -> [Int] {
            let chosen=(source as NSString).range(of:"microscope")
            return TranslatedPage(units).originals(for:.init(page:1,text:"microscope",range:chosen,pageText:source))
        }
        let broken="The [journal header] microscope is calibrated."
        precondition(fragmentOwners(broken,[interrupted])==[0])
        precondition(fragmentOwners(broken+" A second microscope.",[interrupted]).isEmpty)
        precondition(fragmentOwners(broken,[interrupted,termUnit("Another microscope is shown.")]).isEmpty)
        precondition(fragmentOwners("The [header] ultramicroscope is calibrated.",[interrupted]).isEmpty)
        precondition(fragmentOwners(broken,[termUnit("The camera is calibrated.")]).isEmpty)
        let temperatureTerm=translated.highlight("保温",in:1)
        precondition(temperatureTerm==(translated.text as NSString).range(of:"保温",options:.backwards))
        let state=ReaderInteraction(pairs:pairs,pdf:realPDF.path)
        let reader=NSHostingView(rootView:ReaderScreen(state:state).environmentObject(model).frame(width:820,height:450))
        reader.frame=NSRect(x:0,y:0,width:820,height:450)
        func settleReader(){for _ in 0..<12 {reader.layoutSubtreeIfNeeded();RunLoop.current.run(until:Date(timeIntervalSinceNow:0.025))}}
        func descendants<T:NSView>(_ node:NSView,_ type:T.Type)->[T]{ (node as? T).map{[$0]} ?? node.subviews.flatMap{descendants($0,type)} }
        let partialReader=LiteratureBilingualReader.fixture([pairs[0]],pdfPath:realPDF.path,missingUnits:2,locate:{ _ in })
            .environmentObject(model).frame(width:480,height:320)
        let partialHost=NSHostingView(rootView:partialReader)
        partialHost.frame=NSRect(x:0,y:0,width:480,height:320)
        for _ in 0..<10 { partialHost.layoutSubtreeIfNeeded();RunLoop.current.run(until:Date(timeIntervalSinceNow:0.025)) }
        let drawing=descendants(partialHost,TranslatedPDFView.self).first!
        precondition((260...305).contains(drawing.frame.height),"The retry control needs a separate row outside the PDF.")
        try snapshot(partialReader,name:"translation-recovery",width:480,height:320)
        settleReader()
        let field=descendants(reader,SelectableTranslation.TextView.self).first!
        let preview=descendants(reader,LiteraturePDFPreview.PreviewView.self).first!
        field.setSelectedRange(temperatureTerm);settleReader()
        precondition(state.target?.fragments==[.init(quote:"held",context:second)])
        precondition(preview.pdf.highlightedSelections?.first?.string=="held")
        precondition(preview.pdf.highlightedSelections?.first?.range(at:0,on:preview.pdf.currentPage!)==range)
        let other=preview.pdf.currentPage!.selection(for:(original as NSString).range(of:"held"))!
        preview.pdf.setCurrentSelection(other,animate:false);settleReader()
        let firstZH=translated.highlight("保温",in:0)
        precondition(field.layoutManager?.temporaryAttribute(.backgroundColor,atCharacterIndex:firstZH.location,effectiveRange:nil) != nil)
        try saveReaderView(reader, to: out.appendingPathComponent("bilingual-reading.png"))
        for width in [680.0,1100.0] {
            for dark in [false,true] {
                let host=NSHostingView(rootView:LiteratureOverviewView.fixture(report).environmentObject(model).preferredColorScheme(dark ? .dark:.light).frame(width:width,height:830))
                host.appearance=NSAppearance(named:dark ? .darkAqua:.aqua)
                host.frame=NSRect(x:0,y:0,width:width,height:830)
                for _ in 0..<8{RunLoop.current.run(until:Date(timeIntervalSinceNow:0.02));host.layoutSubtreeIfNeeded()}
                precondition(abs(host.fittingSize.width-width)<1,"Overview exceeds viewport")
                let bitmap=host.bitmapImageRepForCachingDisplay(in:host.bounds)!
                host.cacheDisplay(in:host.bounds,to:bitmap)
                try bitmap.representation(using:.png,properties:[:])!.write(to:out.appendingPathComponent("overview-\(Int(width))-\(dark ? "dark":"light").png"))
            }
        }
        let pair: [String: Any] = [
            "nodes": [
                ["id":"a", "title":"Synthetic impedance calibration in layered cathodes under controlled temperatures"],
                ["id":"b", "title":"Synthetic impedance calibration in layered cathodes during cyclic loading"],
            ],
            "direct": [["from":"a", "to":"b"]],
            "referenceCoverage": 1, "totalPapers": 2,
        ]
        for width in [540.0, 780.0] {
            try snapshot(LiteratureOverviewView.fixture(pair).environmentObject(model),
                         name:"paper-pair-\(Int(width))",width:width,height:460)
        }
        for width in [560.0,1000.0] {
            try snapshot(LiteratureOverviewView.fixture(report,selected:"a").environmentObject(model),
                         name:"collection-selection-\(Int(width))",width:width,height:780)
        }
        model.selectedID="synthetic";model.runningChats=["synthetic"];model.chatStartedAt["synthetic"]=Date(timeIntervalSinceNow:-67);model.chatStatuses["synthetic"]="正在读取开放全文并核对原文…"
        let waiting=NSHostingView(rootView:AgentWaitingView().environmentObject(model).frame(width:650,height:90))
        waiting.frame=NSRect(x:0,y:0,width:650,height:90);waiting.layoutSubtreeIfNeeded()
        let bitmap=waiting.bitmapImageRepForCachingDisplay(in:waiting.bounds)!;waiting.cacheDisplay(in:waiting.bounds,to:bitmap)
        try bitmap.representation(using:.png,properties:[:])!.write(to:out.appendingPathComponent("waiting.png"))
        let empty=NSHostingView(rootView:LiteratureOverviewView.fixture(["paperCount":0]).environmentObject(model).frame(width:850,height:650))
        empty.frame=NSRect(x:0,y:0,width:850,height:650);empty.layoutSubtreeIfNeeded()
        let emptyBitmap=empty.bitmapImageRepForCachingDisplay(in:empty.bounds)!;empty.cacheDisplay(in:empty.bounds,to:emptyBitmap)
        try emptyBitmap.representation(using:.png,properties:[:])!.write(to:out.appendingPathComponent("empty-library.png"))
        model.runningChats=[]
        let attachment=root.appendingPathComponent("resources/research/previews/regression.png").path
        model.workspace=["messages":[["id":"m1","text":"请根据这张图对比两条曲线。","role":"user",
                    "attachments":[["id":"image","name":"Synthetic chart","thumbnail":attachment]]]]]
        try snapshot(HistoryView(primary:true).environmentObject(model).background(Ink.canvas),name:"chat-attachment",width:760,height:270)

        let project:[String:Any]=["id":"project","payload":["name":"层状氧化物循环研究"]]
        let dataRows=(1...20).map { cycle in ["循环":cycle,"容量 / mAh":148.9-Double(cycle)*0.6] as [String:Any] }
        let dataset:[String:Any]=["id":"csv","title":"循环寿命数据.csv","rows":120,"revision":1,"sha256":String(repeating:"a",count:64),
            "linkedRecords":[["name":"基准组循环测试"]],"fields":["循环","容量 / mAh"],
            "preview":Array(dataRows.prefix(5))]
        model.notebook.projects=[Entry(raw:project)]
        model.notebook.call={method,_ in
            switch method {
            case "notebookState":return ["projects":[project]]
            case "notebookDatabaseState":return ["datasets":[dataset]]
            case "notebookDatasetPreview":
                return dataset.merging(["dataset_id":"csv","offset":0,"nextOffset":20,"preview":dataRows]){_,page in page}
            default:return [:]
            }
        }
        try snapshot(ResearchDatabaseView(n:model.notebook).environmentObject(model),name:"database-empty",width:860,height:580)
        model.notebook.projectID="project"
        for width in [540.0,1000.0] {
            try snapshot(ResearchDatabaseView(n:model.notebook).environmentObject(model),name:"database-\(Int(width))",width:width,height:580)
        }
        print("PASS: relations, chat attachment, database and waiting views rendered offscreen")
    }
}


@MainActor final class ReaderInteraction:ObservableObject {
    let pairs:[ReadingUnit],pdf:String
    let page:Int
    @Published var selection:LiteraturePDFPreview.Selection?
    @Published var target:LiteraturePDFPreview.Target?
    init(pairs:[ReadingUnit],pdf:String,page:Int=1){self.pairs=pairs;self.pdf=pdf;self.page=page}
}
struct ReaderScreen:View {
    @ObservedObject var state:ReaderInteraction
    var body:some View {
        HStack(spacing:0) {
            LiteraturePDFPreview(path:state.pdf,page:state.page,target:state.target,onSelectionChanged:{state.selection=$0})
            Divider()
            LiteratureBilingualReader.fixture(state.pairs,page:state.page,selection:state.selection,locate:{state.target=$0}).frame(width:310)
        }
    }
}
