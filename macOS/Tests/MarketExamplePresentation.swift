import AppKit
import SwiftUI
import Vision
import ApplicationServices

@main @MainActor struct MarketExamplePresentation {
    struct Failure: Error { let detail: String }

    static func main() async {
        do { try await verify() }
        catch {
            FileHandle.standardError.write(Data(("Presentation check failed: " + String(describing:error) + "\n").utf8))
            exit(EXIT_FAILURE)
        }
    }

    static func verify() async throws {
        let fm = FileManager.default
        let root = URL(fileURLWithPath: fm.currentDirectoryPath)
        let directory = root.appendingPathComponent(ProcessInfo.processInfo.environment["NEXO_MARKET_QA"] ?? "build/market-example-presentation")
        let data = directory.appendingPathComponent("isolated-" + UUID().uuidString)
        let catalog = directory.appendingPathComponent("catalog")
        try fm.createDirectory(at: data, withIntermediateDirectories: true)
        defer {try? fm.removeItem(at:data)}
        NSApplication.shared.setActivationPolicy(.prohibited)
        NSApp.finishLaunching()
        let ownApplication=AXUIElementCreateApplication(getpid())
        _=AXUIElementSetAttributeValue(ownApplication,"AXManualAccessibility" as CFString,kCFBooleanTrue)
        _=AXUIElementSetAttributeValue(ownApplication,"AXEnhancedUserInterface" as CFString,kCFBooleanTrue)
        let model = WorkspaceModel()
        let bridge = try CoreBridge(root: root, dataRoot: data, workflowDirectory: data.appendingPathComponent("workflows"))
        model.bridge = bridge
        defer { bridge.stop(waitForExit: true) }

        let branchModel=WorkspaceModel()
        branchModel.bridge=bridge
        try await branchChecks(branchModel,directory:directory)

        let entries = try await model.call("marketList").objects("items")
        let identifiers=Set(entries.map{$0.string("id")})
        guard identifiers==["nexo/cycling-comparison","nexo/cycling-report","nexo/neware-review","nexo/region-measurement","nexo/stem-columns"] else {throw Failure(detail:"Unexpected bundled tools \(identifiers)")}
        for item in entries {
            let listing = MarketListing(raw: item), kind = item.string("id").replacingOccurrences(of:"nexo/",with:"")
            guard listing.example != nil else { throw Failure(detail: "Real sample could not be decoded") }
            for width in [800, 480] {
                let detail = MarketAgentDetail(selection: MarketSelection(listing: listing), onBack: {}, onChange: {}, edit:{})
                    .environmentObject(model)
                _ = try await render(detail, width: width, height: width == 800 ? 530 : 750,
                                     to: directory.appendingPathComponent("\(kind)-\(width).png"))
                _ = try await render(detail, width:width,height:width == 800 ? 530 : 750,
                                     to:directory.appendingPathComponent("\(kind)-\(width)-expanded.png"),
                                     press:"market.example.details")
            }
        }
        _ = try await model.call("marketInstall", ["ref":entries[0].object("ref")])
        for width in [940, 580] {
            let file = directory.appendingPathComponent("catalog-\(width).png")
            let text = try await render(AgentMarketView().environmentObject(model), width: width, height: 550, to: file, ocr: true,
                                        press:"market.browse")
            let compact = text.replacingOccurrences(of: " ", with: "")
            guard compact.contains(L("工具市场")), entries.filter({compact.contains($0.string("title"))}).count>=2 else {
                throw Failure(detail: "Unexpected catalog at \(width): " + text)
            }
        }
        let installedText = try await render(AgentMarketView().environmentObject(model), width:940, height:550,
                                             to:directory.appendingPathComponent("installed-940.png"), ocr:true)
        let installedTitle = entries[0].string("title")
        let installedOCR=installedText.replacingOccurrences(of:" ",with:"")
        // A distinctive prefix tolerates visually similar final glyphs in Chinese OCR.
        let prefixes=entries.map { String($0.string("title").dropLast(2)) }
        guard Set(prefixes).count==entries.count,installedOCR.contains(prefixes[0]),
              prefixes.dropFirst().allSatisfy({ !installedOCR.contains($0) }) else {
            throw Failure(detail:"Installed filter must show only " + installedTitle + ": " + installedText)
        }

        let url = catalog.appendingPathComponent("neware-review.nexoagent")
        var bundle = try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as! [String: Any]
        var agent = bundle.object("agent")
        agent["id"] = "lab/quality"
        bundle["agent"] = agent
        let external = directory.appendingPathComponent("lab-quality.nexoagent")
        try JSONSerialization.data(withJSONObject: bundle).write(to: external)
        for (file, name, expectation) in [(url, "bundled", "Nexo"), (external, "external", "lab")] {
            let item = try await model.call("marketInspectFile", ["path":file.path]).object("item")
            let detail = MarketAgentDetail(selection: MarketSelection(listing: MarketListing(raw:item), file:file),
                                           onBack:{}, onChange:{}, edit:{}).environmentObject(model)
            let text = try await render(detail, width:800, height:690,
                                        to:directory.appendingPathComponent("import-" + name + ".png"), ocr:true)
            guard text.contains(expectation) else { throw Failure(detail:"Missing package origin: " + text) }
        }
        let old = MarketExample.CustomData.Table(title:nil, columns:[], rows:[["42.3"]])
        let point = MarketExample.CustomData.Table(title:"尺寸", columns:["sample id","粒径 (nm)"], rows:[["sample","42.3"]])
        guard old.exampleValue == nil, point.exampleValue == "粒径 (nm) · 42.3",
              MarketExample([:]) == nil else { throw Failure(detail:"Misleading compact custom result") }
        let generic=MarketRunPreview(outputs:["measurements":["count":1,"rows":[["temperature":42.3]]]],inputs:[:],workflow:[:])
        let compactGeneric=try await render(generic,width:550,height:300,to:directory.appendingPathComponent("tool-summary.png"),ocr:true)
        let expandedGeneric=try await render(generic,width:550,height:360,to:directory.appendingPathComponent("tool-details.png"),
                                             ocr:true,press:"market.result.details")
        guard compactGeneric.contains("measurements"), !compactGeneric.contains("42.3"),expandedGeneric.contains("42.3") else {
            throw Failure(detail:"Measured rows must be available in details: " + compactGeneric + " / " + expandedGeneric)
        }
        let empty = try await render(PlotWorkspaceView(connectsToCore:false).environmentObject(model),
                                     width:720,height:510,to:directory.appendingPathComponent("empty-chat.png"),ocr:true)
        let homeText = empty.replacingOccurrences(of:" ", with:"")
        guard ![L("试用示例数据"),L("核对文献"),L("创建分析工具")].contains(where:{
            homeText.contains($0.replacingOccurrences(of:" ",with:""))
        }) else { throw Failure(detail:"Start actions belong in menus, not on the empty canvas") }
        // The offscreen runner cannot track a native NSMenu. Exercise its actual item separately.
        _=try await render(ComparisonExampleButton().environmentObject(model),width:360,height:72,
                           to:directory.appendingPathComponent("example-action.png"),press:"chat.example.comparison")
        for _ in 0..<200 where model.messages.last?.raw.object("marketResult").isEmpty != false {
            try await Task.sleep(nanoseconds:75_000_000)
        }
        guard let message=model.messages.last, !message.raw.object("marketResult").isEmpty else {
            throw Failure(detail:"The example button did not finish a run: " + (model.error ?? ""))
        }
        guard message.raw.object("marketResult").string("origin")=="example", !model.runningComparisonExample else {
            throw Failure(detail:"The sample must remain identified while its receipt loads")
        }
        let run=MarketResultActions(message:message,sessionID:model.selectedID,width:640).environmentObject(model)
        let started=try await model.call("sessionGet",["id":model.selectedID]).object("marketAgent")
        let form=MarketParameterForm(ports:started.object("inputs"),sampleText:started.string("sample"),
                                     buttonTitle:"用自己的数据运行",inputOrder:started["inputOrder"] as? [String] ?? [],
                                     propertyOrder:started["propertyOrder"] as? [String:[String]] ?? [:]).environmentObject(model)
        let ownInputs=try await render(form,width:600,height:240,to:directory.appendingPathComponent("own-data.png"),ocr:true,press:"market.run.ownInputs")
        guard ownInputs.replacingOccurrences(of:" ",with:"").contains(L("运行参数")) else {throw Failure(detail:"Expected in-chat parameters: "+ownInputs)}
        let spec=started.object("inputs").object("experiment")
        let typed=try WorkflowInputFields.values(ports:["experiment":spec],fields:["experiment.upper_v":"4.45"],
            files:[:],flags:[:],structuredObjects:true)
        guard let values=typed["experiment"] as? [String:Double],values==["upper_v":4.45] else {
            throw Failure(detail:"Experiment conditions must use typed user entries and preserve missing fields")
        }
        let card=try await render(run,width:660,height:258,to:directory.appendingPathComponent("chat-result.png"),ocr:true)
        let compact=card.replacingOccurrences(of:" ",with:"")
        // OCR can drop the dot in "4.3 V". Check the exact values supplied to
        // the rendered label and independently verify its presence in the image.
        let preview=try await model.call("marketResultPreview",["id":model.selectedID,"messageId":message.id])
        let warnings=preview.object("resultCard").objects("fields").filter{$0.string("kind")=="warning"}
        let conditions=warnings.map{MarketRunPreview.comparisonConditions($0.string("value"))}.joined()
        guard compact.contains("80"),compact.contains("90"),conditions.contains("4.3 V / 4.5 V"),
              compact.contains("截止电压上限"),compact.contains("V"),
              !card.contains("synthetic-cycling.csv"),!card.contains("cycling-comparison-paper.pdf"),
              compact.contains("循环原始数据"),compact.contains("查看论文原页"),!compact.contains("建立方法")
        else {throw Failure(detail:card)}
        let detail=try await render(ScrollView{run},width:660,height:760,
                                    to:directory.appendingPathComponent("chat-details.png"),ocr:true,press:"market.result.details")
        guard detail.contains(".csv") && detail.contains(".pdf") else {throw Failure(detail:"Missing original files in run details: " + detail)}
        for (port,name) in [("file","source-rows"),("experiment","source-conditions"),("paper","source-paper")] {
            let text=try await render(ScrollView{run},width:660,height:760,to:directory.appendingPathComponent(name+".png"),ocr:port != "paper",
                                      before:port == "experiment" ? ["market.result.details"] : [],press:"market.evidence."+port,sheet:true)
            if port=="experiment" && (!text.contains("4.3") || text.contains("upper_v") || text.contains("SHA-256")) {
                throw Failure(detail:"Experimental condition labels or values missing: " + text)
            }
        }
        _=try await render(run,width:660,height:860,to:directory.appendingPathComponent("method-from-run.png"),
                           press:"market.result.createMethod",afterCapture:"method.createDraft")
        for _ in 0..<60 where model.messages.last?.raw.object("toolDraft").isEmpty != false {try await Task.sleep(nanoseconds:75_000_000)}
        guard let draft=model.messages.last?.raw.object("toolDraft")["id"] as? String,model.methodDraftToEdit==nil else {throw Failure(detail:"Expected a draft in chat before opening the structure")}
        model.openToolDraft(draft)
        _=try await render(AgentMarketView().environmentObject(model),width:1000,height:640,
                           to:directory.appendingPathComponent("method-editor.png"),
                           press:"method.configureResult",sheet:true)
        let library=LiteratureLibraryView.layoutFixture(projectID:.constant("fixture-a"),showArchived:.constant(false),
                                                        navigation:.constant(false)).environmentObject(model)
        let papers=try await render(library,width:650,height:570,to:directory.appendingPathComponent("library-list.png"),ocr:true)
        guard papers.contains("Example"),papers.contains("2026"),!papers.contains("期刊待补充") else {throw Failure(detail:papers)}
        let project=try await model.call("notebookProjectCreate",["name":"本地阅读验收"])
        let projectID=project.string("id")
        _=try await model.call("notebookDatabaseDemo",["project_id":projectID])
        model.notebook.projectID=projectID
        var dataReady=false, analysisReady=false
        model.notebook.call={method,args in
            let response=try await model.call(method,args)
            if method=="notebookDatasetPreview" {dataReady = !response.objects("preview").isEmpty}
            if method=="notebookDatasetAnalyze" {analysisReady = !response.objects("summary").isEmpty}
            return response
        }
        let database=ResearchDatabaseView(n:model.notebook).environmentObject(model)
        let report=try await render(database,width:650,height:690,to:directory.appendingPathComponent("database-analysis.png"),
                                    ocr:true,before:["本地分析"],press:"计算描述统计",
                                    ready:{dataReady},completed:{analysisReady})
        guard report.contains("temperature") || report.contains("capacity") else {throw Failure(detail:"Expected measured columns in analysis result: " + report)}
        print("Rendered five tools at two sizes, compared values before and after expanding details, opened three original sources, created a method, and checked the literature list and a local database calculation.")
    }

    static func branchChecks(_ model:WorkspaceModel,directory:URL) async throws {
        let chat=try await model.call("createSession")
        let parent=chat.string("id")
        let original="以后回答先给结论。"
        model.apply(try await model.call("chat",["id":parent,"text":original]))
        guard let sent=model.messages.first else {throw Failure(detail:"Expected the original sent message")}
        let initialCount=model.messages.count
        model.draft="保留中的未发送草稿"
        model.runningChats.insert(parent)
        let shell=WorkspaceView(connectsToCore:false).environmentObject(model)
        _=try await render(shell,width:1120,height:740,to:directory.appendingPathComponent("workspace-chat.png"))
        _=try await render(shell,width:1120,height:740,to:directory.appendingPathComponent("workspace-tools.png"),press:"workspace.tools")
        guard model.section == .market else {throw Failure(detail:"Tools did not open while another chat was running")}
        model.openTools()
        _=try await render(shell,width:1120,height:740,to:directory.appendingPathComponent("workspace-catalog.png"),press:"market.browse")
        guard model.section == .market, model.selectedID==parent, model.draft=="保留中的未发送草稿" else {throw Failure(detail:"Tools must replace the detail view and preserve the active chat")}
        _=try await render(shell,width:960,height:720,to:directory.appendingPathComponent("workspace-dots.png"),
            press:"assistant.dots",completed:{model.isDots && !model.navigating})
        guard model.isDots,model.section == .chat,model.runningChats.contains(parent) else {throw Failure(detail:"Dots did not keep the previous running chat available")}
        model.runningChats.remove(parent)
        let table="""
        | 项目 | 论文记载 | 页码 |
        | --- | --- | --- |
        | 材料 | AA7075 挤压棒材，表 1 列出了 Si、Zn、Mg、Cu、Fe、Mn、Cr、Ti 和余量 Al，同批材料用于多组对照实验。 | p4 [PDF 第 4 页](research-assistant://literature/example) |
        | 介质 | 0.01、0.1、0.25 M HCl，缓蚀剂先溶于乙醇再配制，空白组保持相同介质和温度。 | p4 |
        | 温度 | 303、313、323 K | p4 |
        | 关键结果 | 长文本会自然折行，下一行保持独立。 | p26 |
        | 重复性 | 三次测量 | p27 |
        """
        let narrow=HStack(spacing:0){
            Ink.sidebar.frame(width:315)
            ScrollView {MarkdownReply(text:table,fontSize:14).padding(.horizontal,27).padding(.top,24)}
        }.background(Ink.canvas)
        _=try await render(narrow,width:1024,height:640,to:directory.appendingPathComponent("table-1024x640.png"))
        let editModel=NotebookModel()
        editModel.accept(["id":"entry","revision":2,"payload":["notes":"未修改","name":"示例"]])
        editModel.edit("notes","未修改")
        try await editModel.save()
        editModel.edit("name","临时");editModel.edit("name","示例")
        try await editModel.save()
        guard !editModel.dirty,editModel.revision==2 else {throw Failure(detail:"No-op edit changed revision")}
        let galleryModel=WorkspaceModel()
        var cards=[[String:Any]](),figures=[[String:Any]]()
        for index in 1...5 {
            let id="figure-\(index)",version="v\(index)"
            let image=directory.appendingPathComponent(index%2==0 ? "workspace-dots.png":"workspace-tools.png")
            cards.append(["id":version,"figureId":id,"artifactId":version,"sourceLabel":"Synthetic · Sheet \(index)"])
            figures.append(["id":id,"title":"示例图 \(index)","hasArtifact":true,"selectedVersionId":version,
                "versions":[["id":version,"versionNumber":1,"thumbnail":image.path]]])
        }
        let files=cards.map{["name":$0.string("id")+".ndax","sha256":String(repeating:"a",count:64)]}
        galleryModel.workspace=["figures":figures,"messages":[
            ["id":"u","role":"user","text":"绘制曲线","folderSource":["name":"实验数据","files":files]],
            ["id":"a","role":"assistant","text":"已生成 5 张图。","durationMs":13200,"turnEnd":true,"figureGroup":cards]
        ]]
        _=try await render(HistoryView(primary:true).environmentObject(galleryModel),width:800,height:620,
            to:directory.appendingPathComponent("workspace-gallery.png"))
        model.apply(try await model.call("sessionGet",["id":parent]))
        model.draft="保留中的未发送草稿"
        _=try await render(HistoryView().environmentObject(model),width:690,height:450,
                           to:directory.appendingPathComponent("branch-chat.png"),press:"chat.edit.message")
        guard model.draft==original,model.editingPreviousPrompt else {throw Failure(detail:"Edit action did not select sent text")}
        model.cancelPromptEdit()
        guard model.draft=="保留中的未发送草稿" else {throw Failure(detail:"Cancelling edit lost the draft")}
        model.editPrompt(sent)
        let replacement="以后回答请用中文。"
        model.draft=replacement
        model.send()
        for _ in 0..<120 where model.navigating || model.currentChatRunning {try await Task.sleep(nanoseconds:75_000_000)}
        let intact=try await model.call("sessionGet",["id":parent])
        guard model.selectedID != parent,model.workspace.object("branchOf").string("id")==parent,
              model.messages.first?.raw.string("text")==replacement,model.messages.last?.raw.string("role")=="assistant",
              intact.objects("messages").count==initialCount,intact.objects("messages").first?.string("text")==original
        else {throw Failure(detail:"Editing must create a new branch and keep the original chat. "+(model.error ?? ""))}
        print("PASS editing a message creates a branch, cancel restores the draft, Tools replaces chat content and Dots opens while a task runs")
    }

    static func pressButton(_ key:String,in view:NSView) async throws {
        let labels=["market.browse":"浏览市场","chat.example.comparison":"用样例判断两组循环数据能否比较",
                    "market.evidence.file":"循环原始数据","market.evidence.paper":"查看论文原页","market.evidence.experiment":"实验条件",
                    "market.result.details":"运行详情","market.example.details":"样例数据","market.result.createMethod":"用这次分析建立方法","method.createDraft":"建立方法草稿",
                    "workspace.tools":"Tools","assistant.dots":"Dots","chat.edit.message":"编辑后重发","method.configureResult":"结果说明与验收样例","market.run.ownInputs":"用自己的数据运行"]
        let label=labels[key].map(L) ?? key
        func attr(_ obj:NSObject,_ key:String)->AnyObject? {
            let selector=NSSelectorFromString(key)
            return obj.responds(to:selector) ? obj.perform(selector)?.takeUnretainedValue() : nil
        }
        func find(_ obj:NSObject)->NSObject? {
            if (attr(obj,"accessibilityIdentifier") as? String)==key ||
                ["accessibilityTitle","accessibilityLabel","accessibilityHelp"].contains(where:{attr(obj,$0) as? String == label}) {return obj}
            for child in (attr(obj,"accessibilityChildren") as? [NSObject] ?? []) {
                if let found=find(child) {return found}
            }
            return nil
        }
        for _ in 0..<20 {
            view.layoutSubtreeIfNeeded()
            if let item=find(view) {
                let sel=NSSelectorFromString("accessibilityPerformPress")
                typealias Press = @convention(c) (NSObject,Selector)->Bool
                if item.responds(to:sel),unsafeBitCast(item.method(for:sel),to:Press.self)(item,sel) {return}
            }
            try await Task.sleep(nanoseconds:50_000_000)
        }
        guard let window=view.window,let bitmap=view.bitmapImageRepForCachingDisplay(in:view.bounds) else {throw Failure(detail:key)}
        view.cacheDisplay(in:view.bounds,to:bitmap)
        guard let image=bitmap.cgImage else {throw Failure(detail:key)}
        let words=try recognize(image)
        let clean:(String)->String = {$0.replacingOccurrences(of:" ",with:"")}
        guard let word=words.filter({clean($0.text).contains(clean(label))}).min(by:{$0.text.count<$1.text.count}) else {
            throw Failure(detail:"Unavailable action "+key+" in "+words.filter(\.wholeLine).map(\.text).joined(separator:" / "))
        }
        let box=word.boundingBox
        let point=view.convert(NSPoint(x:box.midX*view.bounds.width,y:(view.isFlipped ? 1-box.midY : box.midY)*view.bounds.height),to:nil)
        for type:NSEvent.EventType in [.leftMouseDown,.leftMouseUp] {
            if let event=NSEvent.mouseEvent(with:type,location:point,modifierFlags:[],timestamp:ProcessInfo.processInfo.systemUptime,
                windowNumber:window.windowNumber,context:nil,eventNumber:0,clickCount:1,pressure:1) {window.sendEvent(event)}
        }
    }

    struct Reading {
        let text:String
        let boundingBox:CGRect
        let wholeLine:Bool
    }

    static func opaque(_ image:CGImage) throws -> CGImage {
        guard let context=CGContext(data:nil,width:image.width,height:image.height,bitsPerComponent:8,bytesPerRow:0,
              space:CGColorSpaceCreateDeviceRGB(),bitmapInfo:CGImageAlphaInfo.noneSkipLast.rawValue) else {throw Failure(detail:"Image context")}
        let rect=CGRect(x:0,y:0,width:image.width,height:image.height)
        context.setFillColor(CGColor(gray:1,alpha:1)); context.fill(rect); context.draw(image,in:rect)
        guard let output=context.makeImage() else {throw Failure(detail:"Image capture")}
        return output
    }

    static func recognize(_ raw:CGImage) throws -> [Reading] {
        let image=try opaque(raw)
        // The system OCR can run out of accelerator resources in a headless QA session.
        let environment=ProcessInfo.processInfo.environment
        let binary=(environment["PATH"] ?? "").components(separatedBy:":").map{$0+"/tesseract"}
            .first(where:{FileManager.default.isExecutableFile(atPath:$0)})
        if let binary,let bytes=NSBitmapImageRep(cgImage:image).representation(using:.png,properties:[:]) {
            let file=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString+".png")
            try bytes.write(to:file)
            defer{try? FileManager.default.removeItem(at:file)}
            let process=Process(),out=Pipe()
            process.executableURL=URL(fileURLWithPath:binary)
            process.arguments=[file.path,"stdout","-l","chi_sim+eng","--psm","11","tsv"]
            process.environment=environment.merging(["OMP_THREAD_LIMIT":"1"]) {_,new in new}
            process.standardOutput=out;process.standardError=FileHandle.nullDevice
            try process.run()
            let data=out.fileHandleForReading.readDataToEndOfFile()
            process.waitUntilExit()
            var readings:[Reading]=[], line:[(String,CGRect)]=[], group=""
            func finishLine() {
                for start in line.indices {
                    var box=CGRect.null, text=""
                    for end in start..<line.count {
                        box=box.union(line[end].1)
                        text += line[end].0
                        readings.append(Reading(text:text,boundingBox:box,wholeLine:start==0 && end==line.count-1))
                    }
                }
                line=[]
            }
            for row in String(decoding:data,as:UTF8.self).split(separator:"\n") {
                let f=row.split(separator:"\t",maxSplits:11,omittingEmptySubsequences:false)
                guard f.count==12,f[0]=="5",!f[11].isEmpty,let x=Double(f[6]),let y=Double(f[7]),
                      let w=Double(f[8]),let h=Double(f[9]) else {continue}
                let id=f[1...4].joined(separator:"/")
                if id != group {finishLine();group=id}
                line.append((String(f[11]),CGRect(x:x/Double(image.width),y:1-(y+h)/Double(image.height),
                    width:w/Double(image.width),height:h/Double(image.height))))
            }
            finishLine()
            if process.terminationStatus==0 && !readings.isEmpty {return readings}
        }
        return try autoreleasepool {
            let request=VNRecognizeTextRequest()
            request.recognitionLanguages=["zh-Hans","en-US"]
            request.recognitionLevel = .accurate
            do {try VNImageRequestHandler(cgImage:image).perform([request])}
            catch {
                request.revision=VNRecognizeTextRequestRevision2
                request.usesCPUOnly=true
                try VNImageRequestHandler(cgImage:image).perform([request])
            }
            return (request.results ?? []).compactMap { row in
                row.topCandidates(1).first.map{Reading(text:$0.string,boundingBox:row.boundingBox,wholeLine:true)}
            }
        }
    }

    static func render<V: View>(_ view: V, width: Int, height: Int, to file: URL, ocr: Bool = false,
                                before:[String]=[],press:String?=nil,sheet:Bool=false,afterCapture:String?=nil,
                                ready:(()->Bool)?=nil,completed:(()->Bool)?=nil) async throws -> String {
        let root = view.frame(width:CGFloat(width), height:CGFloat(height), alignment:.topLeading)
            .foregroundStyle(Ink.text).background(Ink.canvas).environment(\.colorScheme, .light)
        let host = NSHostingView(rootView: root)
        let rect = NSRect(x:-4000, y:-4000, width:width, height:height)
        let window = NSWindow(contentRect:rect, styleMask:.borderless, backing:.buffered, defer:false)
        window.isReleasedWhenClosed = false
        window.contentView = host
        window.orderBack(nil)
        defer { window.close() }
        for _ in 0..<12 {
            try await Task.sleep(nanoseconds:35_000_000)
            host.layoutSubtreeIfNeeded()
        }
        var target:NSView=host
        func awaitState(_ flag:(()->Bool)?) async throws {
            guard let flag else {return}
            for _ in 0..<300 where !flag() {try await Task.sleep(nanoseconds:100_000_000)}
            if !flag() {throw Failure(detail:"The page did not finish loading " + file.lastPathComponent)}
            host.layoutSubtreeIfNeeded()
        }
        try await awaitState(ready)
        for action in before {
            try await pressButton(action,in:host)
            try await Task.sleep(nanoseconds:400_000_000)
            host.layoutSubtreeIfNeeded()
        }
        if let press {
            try await pressButton(press,in:host)
            try await awaitState(completed)
            if sheet {
                for _ in 0..<60 where window.attachedSheet?.contentView==nil {try await Task.sleep(nanoseconds:40_000_000)}
                guard let content=window.attachedSheet?.contentView else {throw Failure(detail:"Missing sheet after "+press)}
                target=content
            }
            try await Task.sleep(nanoseconds:450_000_000)
            if !sheet && window.attachedSheet != nil {throw Failure(detail:"Unexpected sheet after "+press)}
            target.layoutSubtreeIfNeeded()
        }
        guard host.fittingSize.width <= CGFloat(width + 1), let bitmap = target.bitmapImageRepForCachingDisplay(in: target.bounds)
        else { throw Failure(detail:"Layout exceeds width for " + file.lastPathComponent) }
        target.cacheDisplay(in:target.bounds, to:bitmap)
        guard let raw=bitmap.cgImage,let png=NSBitmapImageRep(cgImage:try opaque(raw)).representation(using:.png, properties:[:]) else {
            throw Failure(detail:"Failed to render " + file.lastPathComponent)
        }
        try png.write(to:file)
        if let afterCapture {
            try await pressButton(afterCapture,in:target)
            for _ in 0..<60 where window.attachedSheet != nil {try await Task.sleep(nanoseconds:50_000_000)}
        }
        guard ocr, let image = bitmap.cgImage else { return "" }
        let text = try recognize(image).filter(\.wholeLine).map(\.text).joined(separator:"\n")
        try text.write(to:file.deletingPathExtension().appendingPathExtension("txt"), atomically:true, encoding:.utf8)
        return text
    }
}
