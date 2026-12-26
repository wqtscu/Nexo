import AppKit
import PDFKit
import SwiftUI
import WebKit
import Combine
@main struct ChatPresentationTests {
 @MainActor static func main() throws {
  _ = NSApplication.shared;NSApp.setActivationPolicy(.prohibited)
  let root=URL(fileURLWithPath:FileManager.default.currentDirectoryPath)
  let version=(try JSONSerialization.jsonObject(with:Data(contentsOf:root.appendingPathComponent("package.json"))) as! [String:Any]).string("version"),out=root.appendingPathComponent("outputs/v\(version)")
  var checks:[String]=[];var failures:[String]=[]
  func check(_ value:Bool,_ name:String){FileHandle.standardError.write(Data("\(value ? "PASS":"FAIL") \(name)\n".utf8));if value{checks.append(name)}else{failures.append(name)}}
  func settle(_ host:NSView){for _ in 0..<5{RunLoop.current.run(until:Date(timeIntervalSinceNow:0.02));host.layoutSubtreeIfNeeded()}}
  do {
    let code = "    # **literal**\n    result = '"+String(repeating:"x",count:160)+"'\n    return result\n"
    let receipt:[String:Any] = [
        "method":"isolated","rows":1200,"attempts":2,"filename":"[sample](local).csv","model":"fixture",
        "steps":"**Mean** of paired measurements","code":code,"sha256":String(repeating:"a",count:64),
        "scalars":["delta":0.123456789,"n":1200],"bindings":["difference":"delta","change":"delta"]
    ]
    let view = IsolatedEvidence(receipt:receipt)
    check(view.summary == L("计算依据")+" · "+String(format:L("%ld 行"),1200) &&
          view.results == ["change, difference → delta = 0.123456789","n = 1200"],
          "isolated evidence keeps exact numbers, aliases and unbound metrics without inventing a comparison")
    func size(_ evidence:IsolatedEvidence) -> CGSize {
        NSHostingView(rootView:evidence.frame(width:280)).fittingSize
    }
    var reviewed = receipt
    reviewed["review"] = String(repeating:"时间上相邻的观测不能直接视为独立样本。", count:5)
    reviewed["bindings"] = ["delta":"delta"]
    let folded = IsolatedEvidence(receipt:reviewed,expanded:true)
    let expanded = size(IsolatedEvidence(receipt:reviewed,expanded:true,reviewExpanded:true))
    check(folded.results.first == "delta = 0.123456789" &&
          size(IsolatedEvidence(receipt:reviewed)).height == size(view).height &&
          expanded.height > size(folded).height + 40 && abs(expanded.width-280)<1,
          "model review is separate from the result, folded by default and wraps at narrow widths")
    let closed=size(view)
    let details=size(IsolatedEvidence(receipt:receipt,expanded:true))
    let source=size(IsolatedEvidence(receipt:receipt,expanded:true,codeExpanded:true))
    check(closed.height<40 && details.height>closed.height && source.height>details.height+40 &&
          abs(source.width-280)<1, "isolated evidence starts on one line and wraps long code only on second disclosure")
  }
  do {
    let sample = """
    {"filename":"sample.csv","method":"stratified",
     "plan":{"y":"Response","group":{"column":"Batch","values":["A1","B2"]},"strata":[{"column":"Site"}]},
     "audit":{"rows":20,"selectedRows":20,"usedRows":20,"filteredRows":0,"missingRows":0},
     "overall":{"a":{"n":10,"mean":2,"min":1,"max":11,"sd":3.16228,"firstLine":2},
                "b":{"n":10,"mean":9,"min":0,"max":10,"sd":3.16228,"firstLine":12},"difference":7,"se":1.41421},
     "sharedStrata":2,"unmatchedStrata":0,"equalWeightDifference":-1,"equalWeightSE":null,
     "directions":{"positive":0,"negative":2,"zero":0,"oppositeOverall":2,"oppositeEqualWeight":0},
     "strata":[{"key":["North"],"aN":9,"bN":1,"aMean":1,"bMean":0,"difference":-1,"aLine":2,"bLine":12},
               {"key":["South"],"aN":1,"bN":9,"aMean":11,"bMean":10,"difference":-1,"aLine":11,"bLine":13}]}
    """
    var comparison=try JSONSerialization.jsonObject(with:Data(sample.utf8)) as! [String:Any]
    comparison["matched"]=comparison["overall"]
    comparison["sha256"]=String(repeating:"ab",count:32)
    let mixed=ScientificComparison(comparison)
    check(mixed.position(-1)==0 && mixed.position(0)==0.125 && mixed.position(7)==1,
          "opposite signs share the same zero and scale")
    let negative=ScientificComparison(["method":"stratified","overall":["difference":-4],"equalWeightDifference":-2])
    let zero=ScientificComparison(["method":"stratified","overall":["difference":0],"equalWeightDifference":0])
    let missing=ScientificComparison(["method":"stratified","sharedStrata":0,"equalWeightDifference":NSNull()])
    check(negative.position(0)==1 && negative.position(-2)==0.5 && zero.position(0)==0.5 &&
          missing.readings[1].value==nil && missing.readings[1].display==L("无共同层"),
          "negative pairs end at zero, all-zero pairs center and unsupported strata stay missing")
    let holdout:[String:Any]=["method":"holdout","plan":["y":"Capacity"],"train":["rmse":0.05],
                              "validation":["rmse":0.75],"baseline":["rmse":1.25]]
    check(ScientificComparison(holdout).readings.compactMap(\.value)==[0.75,1.25],
          "holdout compares validation error with the training mean baseline")
    let paired=ScientificComparison(["method":"paired","difference":2.123456789,"equalUnitDifference":-0.1])
    let coincidence=ScientificComparison(["method":"coincidence","highRows":500,"highOccasions":80,"sharedOccasions":4])
    check(paired.readings[0].display=="2.12346" && paired.readings[0].value==2.123456789 &&
          paired.position(-0.1)==0, "compact numbers retain the original signed pair contrast")
    check(coincidence.readings.compactMap(\.value)==[80,4],"coincidence compares instants, never rows with instants")
    func renderEvidence(_ receipt:[String:Any],_ name:String,width:CGFloat,dark:Bool=false,expanded:Bool=false) throws {
        let view=ScientificEvidence(receipt:receipt,expanded:expanded).padding(16).frame(width:width)
            .background(Ink.canvas).environment(\.colorScheme,dark ? .dark:.light)
        let host=NSHostingView(rootView:view)
        host.appearance=NSAppearance(named:dark ? .darkAqua:.aqua)
        let size=host.fittingSize
        check(abs(size.width-width)<1 && size.height>65 && (expanded ? size.height>300:size.height<300),
              "science evidence fits \(width) pt and respects disclosure state")
        host.frame=NSRect(origin:.zero,size:size)
        settle(host)
        let bitmap=host.bitmapImageRepForCachingDisplay(in:host.bounds)!
        host.cacheDisplay(in:host.bounds,to:bitmap)
        try bitmap.representation(using:.png,properties:[:])!.write(to:out.appendingPathComponent("science-\(name).png"))
    }
    try renderEvidence(comparison,"summary",width:560)
    try renderEvidence(holdout,"holdout-dark",width:300,dark:true)
    try renderEvidence(comparison,"details",width:560,expanded:true)
  }
  do {
    let current:[String:Any]=["op":"last","column":"load","record":17,"value":15]
    let baseline:[String:Any]=["op":"first","column":"load","record":2,"value":12]
    let change:[String:Any]=["op":"percent_change","left":current,"right":baseline]
    let percent=CalculationStep.describe(change,result:25,grouped:true)
    check(percent.count==3 && percent[0].title.contains("100 × (A − B) ÷ B = 25") &&
          percent[1].title.contains("A · ") && percent[1].title.hasSuffix(" = 15") &&
          percent[2].title.contains("B · ") && percent[2].title.hasSuffix(" = 12"),
          "percent change shows the baseline denominator and both operands")
    let rank=CalculationStep.describe(["op":"nearest_rank","column":"load","p":0.75,"valid":5,"rank":4,"record":17],result:15)
    check(rank[0].title.contains("[load] ↑ (x₁ … xₙ)") && rank[0].title.contains("k = ⌈0.75 × 5⌉ = 4 · x[4] = 15") &&
          rank[0].audit.contains(L("数据序号（从首条非空记录起）")+" 17"),
          "nearest rank selects a one-based observation without interpolation and retains its source record")
    var raw=change
    raw["source"]="rows"
    let rows=CalculationStep.describe(raw,result:25,grouped:true)
    check(rows.count==3 && percent.count==3 && rows[0].title.contains(L("原始数据")) &&
          rows[1].audit.contains(L("数据序号（从首条非空记录起）")+" 17") &&
          rows[2].audit.contains(L("数据序号（从首条非空记录起）")+" 2") &&
          percent[1].audit.contains(L("分组序号（按首次出现排序）")+" 17"),
          "raw row operands keep original observation numbers alongside grouped metrics")
  }
  do {
    let line=CalculationStep.describe(["op":"slope","key":"drift","columns":["time","load"],"valid":31],result:2.25)
    check(line[0].title.contains("[load] = β₀ + β₁ × [time]") && line[0].audit.contains("31"),"fit labels the predictor and the paired count")
    let delta=CalculationStep.describe(["op":"max_decrease","column":"power","record":34])
    check(delta[0].title.contains("xᵢ₋₁ − xᵢ") && delta[0].audit.contains("34"),"drop shows subtraction order and later observation")
    let converted=CalculationStep.describe(["op":"per_mille","left":["op":"sum","column":"mass"],"right":["op":"sum","column":"power"]])
    check(converted.count==3 && converted[0].title.contains("1000 × A ÷ B"),"unit factor is visible with both operands")
    let m=WorkspaceModel()
    m.folderProjects = [Entry(raw:["id":"lab","title":"Lab A"])]
    m.apply(["id":"session","researchProjectId":"lab","messages":[]])
    m.draft="Why did the second batch differ?"
    m.selectedReferences=[Entry(raw:["id":"input","kind":"image"])]
    let scope=ResearchHandoffScope.capture(m)
    var draft=ResearchHandoffDraft(question:scope.original)
    check(scope.projectName=="Lab A" && scope.matches(m) && !ResearchHandoffDraft(question:"  \n ").ready,
          "handoff requires a question and keeps the current project and original input")
    let field=HandoffRecord(["kind":"record","id":"r7","title":"Specimen","summary":"local-only A23","version":2,"fingerprint":"old"])!
    let changed=HandoffRecord(["kind":"record","id":"r7","title":"Specimen","summary":"local-only A23","version":2,"fingerprint":"new"])!
    check(field.matches(" a23 ") && !field.matches("other") && HandoffRecord(["kind":"dataset","id":"d","version":1,"fingerprint":"ok"]) == nil,
          "record picker searches local metadata and excludes datasets")
    let requests=ResearchHandoffDraft.Mode.allCases.map { mode in
        var copy=draft
        copy.mode=mode
        return copy.compose(project:nil)
    }
    check(Set(requests).count==3 && requests.allSatisfy{$0.contains(scope.original) && !$0.contains(L("异常与调整")) && !$0.contains("Lab A")},
          "three review modes omit blank fields and never invent a project")
    draft.change="Delayed cooling"
    draft.records=[field]
    check(!draft.place(in:m,scope:scope,verified:[changed]) && !draft.place(in:m,scope:scope,verified:[]) && m.draft==scope.original,
          "changed or missing citations cannot silently become a broader project inquiry")
    m.workspace["databaseContext"]=["id":"frozen"]
    check(ResearchHandoffScope.capture(m).projectName==nil && !draft.place(in:m,scope:scope,verified:[field]),
          "a frozen database context never widens into a project search")
    m.workspace.removeValue(forKey:"databaseContext")
    m.draft="replacement"
    check(!draft.place(in:m,scope:scope,verified:[field]) && m.draft=="replacement","handoff does not overwrite a newer draft")
    m.draft=scope.original
    check(draft.place(in:m,scope:scope,verified:[field]) && m.draft.contains(scope.original) && m.draft.contains("Delayed cooling") &&
          m.draft.contains(field.citation) && !m.draft.contains(field.summary) && m.selectedReferences.map(\.id)==["input"] &&
          m.messages.isEmpty && m.runningChats.isEmpty, "verified citations enter an editable draft without summaries, sending or losing attachments")
    m.apply(["id":"other","researchProjectId":"lab","messages":[]])
    check(!draft.place(in:m,scope:scope,verified:[field]) && m.draft.isEmpty, "handoff cannot write into another chat")
  }
  check(ResearchShortcut.matches("/TO",hasReferences:false) == [.tool],"slash menu supports mixed-case command prefixes")
  check(!ResearchShortcut.matches("/",hasReferences:false).contains(.references) && ResearchShortcut.matches("/",hasReferences:true).contains(.references),"only offer reference commands with available objects")
  check(["/Users/me/data.csv","/chart data","find /chart","/tool\n"].allSatisfy{ResearchShortcut.matches($0,hasReferences:true).isEmpty},"file paths and ordinary text are never menu commands")
  do {
    let m=WorkspaceModel()
    m.apply(["id":"home","draft":true,"titleSource":"placeholder","messages":[]])
    m.selectedReferences=[Entry(raw:["id":"input","kind":"image"])]
    ResearchShortcut.tool.begin(m)
    let original=m.draft
    ResearchShortcut.chart.begin(m)
    check(!original.isEmpty && original==m.draft && m.selectedReferences.map(\.id)==["input"] && m.messages.isEmpty && m.runningChats.isEmpty,"starters preserve attachments and drafts without sending")
    m.apply(["id":"other","messages":[]])
    m.apply(["id":"home","messages":[]])
    check(m.draft==original && m.selectedReferences.map(\.id)==["input"],"returning to a chat restores its starter and input")
    func msg(_ id:String,_ kind:String,_ run:String,_ extra:[String:Any]=[:]) -> Entry {
        Entry(raw:["id":id,"role":"assistant","kind":kind,"runId":run].merging(extra){ _,value in value })
    }
    let entries=[msg("s","agent_update","1"),msg("r","workflow_result","1",["marketResult":["id":"output"]]),msg("t","agent_tool","1"),msg("f","agent","1"),msg("n","agent_tool","2"),msg("e","agent_update","2",["error":true])]
    let groups=ConversationGroup.history(entries,marketAgent:[:])
    check(groups.map{$0.entries.map(\.id)} == [["s","t"],["r"],["f"],["n"],["e"]],"late receipts fold into the same run and preserve every result and error")
    check(groups.map(\.isActivity) == [true,false,false,true,false],"results, answers and error messages stay outside the activity disclosure")
  }
  do {
    let file:[String:Any]=["input":"file","rows":[2,5]]
    func inputs(_ source:[String:Any]) -> [String] {
        MarketRunPreview.directSources(in:["sources":[file,source]]).map{$0.string("input")}
    }
    check(inputs(["input":"paper","pageInput":"paper_page"])==["paper","file"],"page parameters and experimental rows stay directly accessible")
    check(inputs(["input":"paper","page":2])==["paper","file"],"direct paper pages remain available with raw rows")
    check(inputs(["input":"paper","page":0,"pageInput":"  "]).isEmpty,"do not invent a page when no locator exists")
  }
  let citations=(1...8).map{n in Entry(raw:["id":"source-\(n)","marker":"L\(n)","title":n%2==0 ? "Ayyubi 等 — Unsupervised defect clustering in atomic-resolution microscopy using a convolutional variational autoencoder: comparing methods and experimental evidence":"跨尺度显微结构表征与材料分析 — 多篇文献的完整标题、方法及实验条件对比", "page":n])}
  var heights:[CGFloat]=[]
  for width in [300.0,800.0] {
   let list = LiteratureCitationList(citations:citations){_ in}
   let collapsed = NSHostingView(rootView:list.frame(width:width))
   check(collapsed.fittingSize.height < 45,"eight citations default to one disclosure at \(width)")
   let host=NSHostingView(rootView:list.citationRows.frame(width:width))
   let size=host.fittingSize;FileHandle.standardError.write(Data("size \(width): \(size)\n".utf8));host.frame=NSRect(x:0,y:0,width:width,height:size.height);settle(host)
   check(abs(size.width-width)<1,"citation panel respects \(width) point viewport")
   check(size.height>8*25,"all eight sources occupy vertical rows at \(width)")
   heights.append(size.height)
   let bitmap=host.bitmapImageRepForCachingDisplay(in:host.bounds)!;host.cacheDisplay(in:host.bounds,to:bitmap)
   try bitmap.representation(using:.png,properties:[:])!.write(to:out.appendingPathComponent("citations-\(Int(width)).png"))
  }
  check(heights[0]>heights[1],"narrow layout expands vertically for complete titles")
  do {
   func event(_ id:String,_ kind:String,_ run:String="r1",role:String="assistant",error:Bool=false) -> Entry {
    Entry(raw:["id":id,"kind":kind,"role":role,"runId":run,"error":error])
   }
   let sequence = [event("1","agent_update"), event("2","agent_tool"), event("3","agent_update"),
                   event("4","agent_tool","r2"), event("5","agent_supplement","r2",role:"user"),
                   event("6","agent_update","r2",error:true),event("7","agent","r2")]
   let live = ConversationGroup.history([event("u","agent",role:"user"),event("a","agent_update"),event("b","agent_tool")],marketAgent:[:],running:true)
   check(live.flatMap{$0.entries.map(\.id)}==["u"],"running chat hides transient steps")
   let groups = ConversationGroup.history(sequence,marketAgent:[:])
   check(groups.map { $0.entries.map(\.id) } == [["1","2","3"],["4"],["5"],["6"],["7"]],
         "updates and tools share one trace per run, in persisted order")
   check(groups.map(\.isActivity) == [true,true,false,false,false],
         "supplements, errors and final answers stay in the conversation")
  }
  do {
   let photo=URL(fileURLWithPath:"/current/image.png")
   check(WorkspaceModel.dropAsImage(photo,toolInputs:[:]),"an ordinary image drop stays a visual reference")
   check(!WorkspaceModel.dropAsImage(photo,toolInputs:["image":["type":"file","extensions":["png"]]]),
         "a matching image file dropped into an extension becomes its local tool input")
   let mixed=[photo,URL(fileURLWithPath:"/current/log.csv"),URL(fileURLWithPath:"/current/field.JPEG")]
   let chat=WorkspaceModel()
   chat.settings=["modelOptions":["models":[["id":"deepseek-flash","vision":false],["id":"visual","vision":true]]]]
   chat.model="deepseek-flash"
   check(chat.droppedImageReferences(mixed).isEmpty,"a text-only chat receives the entire mixed drop as local files")
   chat.model="visual"
   check(chat.droppedImageReferences(mixed)==[mixed[0],mixed[2]],"a visual chat keeps both images as references and CSV as a file")
   chat.workspace["marketAgent"]=["inputs":["image":["type":"file","extensions":["png"]]]]
   check(chat.droppedImageReferences(mixed)==[mixed[2]],"extension inputs take precedence over visual references")
  }
  // An active team owns model routing even when the ordinary chat model is offline.
  do {
   let team = WorkspaceModel()
   team.model = "offline-model"
   team.settings = ["networkMode":"cloud","configuredProviders":["lab"],"modelOptions":["models":[
    ["id":"offline-model","provider":"missing","vision":false],["id":"commander","provider":"lab","vision":false],
    ["id":"visual-worker","provider":"lab","vision":true]]]]
   let nodes = ResearchTeamNode.example(model:"visual-worker")
   let config: [String:Any] = ["enabled":true,"commanderModel":"commander","nodes":nodes.map(\.json)]
   team.apply(["id":"team-a","messages":[],"teamConfig":config])
   team.draft = "Compare two experiments"
   team.selectedReferences = [Entry(raw:["id":"image","kind":"image"])]
   let photo=URL(fileURLWithPath:"/current/image.png")
   check(team.droppedImageReferences([photo]) == [photo],"a visual team can receive a dropped image with a text-only ordinary chat model")
   check(!team.modelReady && team.teamModelsReady && team.canSendDraft && !team.draftNeedsVisionModel,
         "configured team can use its visual worker independently of the ordinary chat model")
   check(ResearchTeamNode.prerequisites(of:"review",in:nodes) == Set(["analysis","literature"]),
         "review receives the configured upstream workers")
   team.event("studio:session",["id":"team-a","session":["id":"team-a","teamConfig":config,"teamRun":["id":"run-a","phase":"synthesis"]]])
   check(team.workspace.object("teamRun").string("phase") == "synthesis","live team progress reaches the active chat")
   team.apply(["id":"team-b","messages":[]])
   team.settings["networkMode"] = "offline"
   check(!team.teamEnabled, "team selection belongs to a specific chat")
   for command in ["查看工具偏好","关闭团队","启用团队","采用这个工具版本","以后回答中文"] {
    team.draft = command
    check(team.canSendDraft,"local agent instruction stays available: " + command)
   }
   team.openToolDraft("draft-01")
   check(team.methodDraftToEdit == "draft-01" && team.section == .market,"tool-draft result opens the matching editor")
  }
  let m=WorkspaceModel();m.settings=["preferences":["providerSharksEnabled":true,"reduceMotion":true]];m.apply(["id":"empty-a","title":"新聊天","messages":[],"focusMode":"chat"])
  m.starting=true;m.event("studio:startup",["phase":"research_index"])
  check(m.startupActivity=="正在读取实验资料索引…","startup status identifies the real in-progress stage")
  m.event("studio:startup",["phase":"unrecognized-private-value"])
  check(m.startupActivity=="正在读取实验资料索引…","unknown startup payload is not displayed as user-facing status")
  m.starting=false;m.event("studio:startup",["phase":"chats"])
  check(m.startupActivity=="正在读取实验资料索引…","late startup events do not overwrite the connected workspace status")
  let host=NSHostingView(rootView:WorkspaceView(connectsToCore:false).environmentObject(m).frame(width:1100,height:700))
  let window=NSWindow(contentRect:NSRect(x:0,y:0,width:1100,height:700),styleMask:.borderless,backing:.buffered,defer:false);window.isReleasedWhenClosed=false;window.contentView=host;settle(host)
  func decorationCount(_ view:NSView)->Int {
   (view is WKWebView ? 1 : 0) + view.subviews.map(decorationCount).reduce(0,+)
  }
  check(editor(host) != nil && decorationCount(host)==0,"empty chat starts directly in the native composer, including with legacy preferences")
  for n in 0..<4 {
   m.navigating=true;settle(host)
   m.apply(["id":"empty-\(n)","title":"新聊天","messages":[],"focusMode":"chat"]);m.navigating=false;settle(host)
   check(editor(host) != nil && decorationCount(host)==0,"new chat keeps its editor without decorative web content \(n)")
  }
  m.workspace["messages"]=[["id":"m1","role":"user","text":"Synthetic test"]];settle(host)
  check(editor(host) != nil,"composer remains accessible in populated chat")
  m.workspace["messages"]=[]
  for section in [WorkspaceSection.literature, .market, .research] {
   m.showSection(section);settle(host);check(m.section==section,"can navigate to \(section) from chat")
  }
  m.showSection(.chat);settle(host);check(editor(host) != nil && decorationCount(host)==0,"returning to chat restores the native composer")

  check(SidebarSizing.width(120,in:1400)==220,"sidebar enforces readable minimum width")
  check(SidebarSizing.width(700,in:1400)==440,"sidebar enforces maximum width")
  check(SidebarSizing.width(400,in:900)==340,"sidebar preserves at least 560 points for chat")
  check(SidebarSizing.width(.nan,in:1200)==260,"invalid stored sidebar width falls back safely")
  let divider=SidebarDividerView();divider.availableWidth=1000;var savedWidth=0.0;divider.onResize={savedWidth=$0}
  divider.resize(to:360);check(savedWidth==360,"divider updates bound width")
  _=divider.accessibilityPerformIncrement();check(savedWidth==380,"sidebar accessibility increment works")
  _=divider.accessibilityPerformDecrement();check(savedWidth==360,"sidebar accessibility decrement works")
  divider.resize(to:900);check(savedWidth==440,"divider clamps drag to layout limit")

  // Exercise the actual navigation coordinator over a delayed local JSON bridge.
  // This exposes the transient disabled flash that endpoint screenshots missed.
  m.apply(["id":"repeat","title":"新聊天","messages":[],"focusMode":"chat"])
  m.workspaces += (1...35).map{Entry(raw:["id":"history-\($0)","title":"已有科研聊天 \($0)","createdAt":$0])}
  m.draft="保留的输入草稿";m.references=[Entry(raw:["id":"ref-existing","title":"已有引用"])];settle(host)
  func editor(_ view:NSView)->ChatTextView?{if let v=view as? ChatTextView{return v};for child in view.subviews{if let v=editor(child){return v}};return nil}
  func snapshot(_ rect:NSRect?=nil)->Data {
   let area=rect ?? host.bounds
   let b=host.bitmapImageRepForCachingDisplay(in:area)!
   host.cacheDisplay(in:area,to:b)
   return b.representation(using:.png,properties:[:])!
  }
  func sidebarEdge(_ view:NSView)->CGFloat? {
   if let divider=view as? SidebarDividerView,divider.edge == .sidebar {
    return divider.convert(divider.bounds,to:host).minX
   }
   for child in view.subviews {if let edge=sidebarEdge(child){return edge}}
   return nil
  }
  let rail=NSRect(x:0,y:0,width:sidebarEdge(host) ?? 0,height:host.bounds.height)
  let sidebarBefore=rail.width>0 ? snapshot(rail):nil
  check(editor(host)?.string==m.draft && !m.draft.isEmpty,"the source draft is visible before starting a chat")
  let beforeNavigation=snapshot()
  let fixture=root.appendingPathComponent("build/v\(version)/navigation-fixture")
  try FileManager.default.createDirectory(at:fixture.appendingPathComponent("shared"),withIntermediateDirectories:true)
  try FileManager.default.createDirectory(at:fixture.appendingPathComponent("runtime/node/bin"),withIntermediateDirectories:true)
  let node=fixture.appendingPathComponent("runtime/node/bin/node")
  if !FileManager.default.fileExists(atPath:node.path){try FileManager.default.createSymbolicLink(at:node,withDestinationURL:root.appendingPathComponent("runtime/darwin-arm64/node/bin/node"))}
  let server="""
  const fs=require('fs');let calls=[],completions=[],refreshes=[],lateChatCount=0,blockRefresh=true;
  fs.writeFileSync('calls.json','[]');
  require('readline').createInterface({input:process.stdin}).on('line',line=>{
    const r=JSON.parse(line);calls.push(r.method);fs.writeFileSync('calls.json',JSON.stringify(calls));
    const reply=(result,error)=>process.stdout.write(JSON.stringify({id:r.id,result,error})+'\\n');
    if(r.method==='deleteSession')setTimeout(()=>r.params.id==='delete-failure'?reply(null,'Synthetic deletion failure'):reply({deletedId:r.params.id,trash:{id:'trash-'+r.params.id,title:'Removed chat',deletedAt:1}}),250);
    else if(r.method==='createSession')setTimeout(()=>r.params.projectId==='fail'?reply(null,'Synthetic navigation failure'):reply({id:r.params.excludeId?'replacement':r.params.projectId==='next'?'next':'repeat',title:'新聊天',focusMode:'chat',messages:[]}),550);
    else if(r.method==='chat' && r.params.id==='late-refresh' && lateChatCount++===0)reply({id:'late-refresh',title:'Saved response',messages:[{id:'complete',role:'assistant',text:'Already finished'}]});
    else if(r.method==='chat' && r.params.id==='stalled-recovery')reply(null,'Synthetic rejected send');
    else if(r.method==='sessionGet' && r.params.id==='stalled-recovery'){}
    else if(r.method==='releaseRefresh'){for(const complete of refreshes.splice(0))complete();reply({});}
    else if(r.method==='chat' && r.params.id==='failed-send')setTimeout(()=>reply(null,'Synthetic send failure before persistence'),120);
    else if(r.method==='supplementChat')setTimeout(()=>reply({accepted:false}),120);
    else if(r.method==='settingsSave' && r.params.networkMode){fs.writeFileSync('network-policy.json',JSON.stringify(r.params));reply({networkMode:r.params.networkMode,configuredProviders:['deepseek']});}
    else if(r.method==='credentialsFileSave')reply(null,'Synthetic settings save failure');
    else if(r.method==='researchExample')reply({id:r.params.id,title:'Example',messages:[],artifact:{id:'example'}});
    else if(r.method==='chat'){
      const id=r.params.id,emit=(event,data)=>process.stdout.write(JSON.stringify({event,data})+'\\n');
      const session={id,title:'Completed '+id,focusMode:'chart',activeFigureId:'agent-target',messages:[{id:'user-'+id,role:'user',text:r.params.text},{id:'reply-'+id,role:'assistant',text:'Final '+id}],figures:[{id:'saved',title:'Saved figure',hasArtifact:true,versions:[{id:'old',versionNumber:1,thumbnail:''}]}]};
      setTimeout(()=>emit('studio:stream',{id,text:'Early '+id}),100);
      setTimeout(()=>{emit('studio:progress',{id,text:'Working '+id});emit('studio:session',{id,session})},1200);
      completions.push(()=>reply(session));
    }
    else if(r.method==='exitFixture')process.exit(0);
    else if(r.method==='finishMockTasks'){for(const complete of completions.splice(0))complete();reply({});}
    else if(r.method==='bootstrap')reply({sessions:[{id:'research-restored',title:'Restored research chat'}],settings:{preferences:{providerSharksEnabled:false}}});
    else if(r.method==='researchProjects')reply({projects:[{id:'research-scope',title:'Restored scope'}]});
    else if(r.method==='settingsGet')reply({networkMode:'cloud',configuredProviders:['deepseek'],preferences:{providerSharksEnabled:false}});
    else if(r.method==='sessionGet')reply({id:r.params.id,researchProjectId:r.params.id==='research-restored'?'research-scope':'',title:'Saved chat',focusMode:'chart',activeFigureId:'agent-target',messages:[{id:'result',role:'assistant',text:'Saved chart',figureId:'saved',artifactId:'old'}],figures:[{id:'saved',title:'Saved figure',hasArtifact:true,versions:[{id:'old',versionNumber:1,thumbnail:''}]}]});
    else if(r.method==='figureSnapshot')reply({figureId:'saved',title:'Saved figure',artifact:{id:'old',png:'',versionNumber:1}});
    else if(r.method==='cancelChat'){fs.writeFileSync('cancelled.json',JSON.stringify(r.params));reply({});}
    else if(r.method==='referenceIndex' && r.params.id==='late-refresh' && blockRefresh){blockRefresh=false;refreshes.push(()=>reply({value:[]}));}
    else if(r.method==='referenceIndex')reply({value:[{id:'ref-next',title:'新聊天引用'}]});
    else if(r.method==='workbenchState')reply({sessionId:r.params.id});
    else if(r.method==='plotSkills')reply({items:[]});
    else reply({});
  });
  """
  try server.write(to:fixture.appendingPathComponent("shared/server.cjs"),atomically:true,encoding:.utf8)
  let bridge=try CoreBridge(root:fixture);m.bridge=bridge;bridge.onEvent={event,data in m.event(event,data)}
  defer{bridge.stop(waitForExit:true)}
  var sessionPublications=0,sidebarPublications=0,referencePublications=0
  let observers=[m.$workspace.dropFirst().sink{_ in sessionPublications+=1},m.$workspaces.dropFirst().sink{_ in sidebarPublications+=1},m.$references.dropFirst().sink{_ in referencePublications+=1}]
  func awaitNavigation(){let end=Date(timeIntervalSinceNow:4);while m.navigating && Date()<end{RunLoop.current.run(until:Date(timeIntervalSinceNow:0.02))};settle(host)}
  m.newWorkspace();settle(host)
  check(m.navigating,"delayed new chat remains guarded while pending")
  let duringNavigation=snapshot();try beforeNavigation.write(to:out.appendingPathComponent("navigation-before.png"));try duringNavigation.write(to:out.appendingPathComponent("navigation-pending.png"))
  // The right pane changes immediately. Only the shared sidebar should remain pixel-identical.
  check(sidebarBefore != nil && sidebarEdge(host)==rail.width && sidebarBefore==snapshot(rail),"pending new chat preserves sidebar position and pixels")
  check(m.startingChat && beforeNavigation != duringNavigation && editor(host)==nil,"loading hides the previous chat and composer immediately")
  m.newWorkspace();awaitNavigation()
  let repeatedCalls=try JSONSerialization.jsonObject(with:Data(contentsOf:fixture.appendingPathComponent("calls.json"))) as! [String]
  check(repeatedCalls==["createSession"],"repeat click coalesces and same chat skips reference/workbench reload")
  check(sessionPublications==0 && sidebarPublications==0 && referencePublications==0,"same-chat response republishes no chat sidebar or reference state")
  check(m.draft=="保留的输入草稿" && m.references.first?.id=="ref-existing","same-chat response preserves draft and current references")
  check(!m.startingChat && editor(host)?.string==m.draft,"same-chat response restores the visible editor and its draft")
  m.newWorkspace(projectId:"next");awaitNavigation()
  check(m.selectedID=="next" && m.draft.isEmpty,"real new chat commits its new identity and clears old draft")
  check(m.references.first?.id=="ref-next" && m.workbench.string("sessionId")=="next","real new chat refreshes its own context")
  check(!m.startingChat && editor(host)?.string=="","a new chat shows an empty editor without the previous draft")
  check(m.workspaces.contains{$0.id=="history-20"},"existing sidebar history survives navigation")
  m.draft="失败时保留";m.newWorkspace(projectId:"fail");awaitNavigation()
  check(!m.navigating && m.selectedID=="next" && m.draft=="失败时保留" && m.error != nil,"failed new chat releases guard and preserves current work")
  check(!m.startingChat && editor(host)?.string==m.draft,"failed navigation restores the visible draft")
  withExtendedLifetime(observers){}

  let offlineCalls=try Data(contentsOf:fixture.appendingPathComponent("calls.json"))
  let retained=Entry(raw:["id":"offline-picture","kind":"image","title":"Synthetic chart"])
  m.settings=["networkMode":"offline","configuredProviders":["deepseek"],"preferences":["providerSharksEnabled":false]]
  m.draft="离线保留的研究问题";m.selectedReferences=[retained];m.send();settle(host)
  let callsAfterOffline=try Data(contentsOf:fixture.appendingPathComponent("calls.json"))
  check(!m.canSendDraft && m.draft=="离线保留的研究问题" && m.selectedReferences.first?.id==retained.id &&
        !m.currentChatRunning && offlineCalls==callsAfterOffline,"offline chat keeps the draft and image without calling the model")

  m.model="deepseek-v4-pro"
  m.settings=["configuredProviders":["deepseek"],"preferences":["providerSharksEnabled":false],"modelOptions":["models":[
    ["id":"deepseek-v4-pro","title":"DeepSeek V4 Pro","provider":"deepseek","vision":false],
    ["id":"deepseek-flash","title":"DeepSeek Flash","provider":"deepseek","vision":true],
    ["id":"qwen3.8-flash","title":"Qwen3.8 Flash","provider":"qwen","vision":true]
  ]]]
  m.send();settle(host)
  let callsWithTextModel=try Data(contentsOf:fixture.appendingPathComponent("calls.json"))
  check(m.draftNeedsVisionModel && !m.canSendDraft && m.selectedReferences.first?.id==retained.id &&
        callsWithTextModel==offlineCalls,"text-only model keeps the attachment draft and makes no chat call")
  check(m.configuredVisionModels.map(\.id)==["deepseek-flash"],"image notice offers configured vision models")
  try snapshot().write(to:out.appendingPathComponent("image-unsupported-model.png"))
  var channelSettings=m.settings
  var choices=channelSettings.object("modelOptions").objects("models")
  choices.append(["id":"chatgpt:test","title":"Plan model","provider":"chatgpt","vision":true])
  choices.append(["id":"chatgpt:retired","provider":"chatgpt","unavailable":true])
  channelSettings["modelOptions"]=["models":choices]
  channelSettings["hasApiKey"]=true
  channelSettings["commercial"]=["channel":"managed","modelIDs":["qwen3.8-flash"]]
  m.settings=channelSettings
  m.model="qwen3.8-flash"
  check(m.composerModelChoices.map(\.id)==["qwen3.8-flash"] && m.configuredVisionModels.map(\.id)==["qwen3.8-flash"],"managed menu and image suggestions follow the platform catalogue")
  m.model="chatgpt:test"
  check(m.composerModelChoices.map(\.id)==["chatgpt:test"] && m.configuredVisionModels.map(\.id)==["chatgpt:test"],"ChatGPT menu excludes API and retired plan models")
  m.model="deepseek-flash"

  // Real asynchronous model/UI coordinator, driven by an entirely local mock.
  m.apply(["id":"task-a","title":"A","messages":[],"focusMode":"chat"])
  m.settings=["configuredProviders":["deepseek"],"preferences":["providerSharksEnabled":false]]
  m.draft="任务 A";m.send();settle(host)
  check(m.currentChatRunning && !m.busy,"AI marks only its chat busy and keeps navigation enabled")
  RunLoop.current.run(until:Date(timeIntervalSinceNow:0.25));settle(host)
  check(!m.messages.contains{$0.raw.string("text")=="Early task-a"} && m.currentChatRunning,"provisional text stays hidden while the task is running")
  try snapshot().write(to:out.appendingPathComponent("streaming-active.png"))
  m.newWorkspace(projectId:"next");awaitNavigation()
  check(m.selectedID=="next" && !m.currentChatRunning && m.runningChats.contains("task-a"),"new chat opens while A continues in background")
  check(m.messages.isEmpty,"A stream does not leak into new chat")
  m.draft="任务 B";m.send();m.draft="B 的下一条草稿";settle(host)
  check(m.runningChats==Set(["task-a","next"]),"two chats can run independently")
  RunLoop.current.run(until:Date(timeIntervalSinceNow:0.45));settle(host)
  check(m.selectedID=="next" && m.draft=="B 的下一条草稿","A result events preserve B selection and draft")
  check(!m.messages.contains{$0.raw.string("text")=="Early next"} && m.currentChatRunning,"the current chat keeps a single task status")
  try snapshot().write(to:out.appendingPathComponent("background-draft.png"))
  m.select(Entry(raw:["id":"task-a","title":"A"]));awaitNavigation()
  check(m.focusMode=="chat" && m.currentChatRunning,"returning to a running chat defaults to chat")
  if let result=m.messages.first{m.openMessageResult(result);awaitNavigation()}
  check(m.focusMode=="chart" && m.previewingFigure && m.artifact.string("id")=="old","running chat opens saved figure through read-only snapshot")
  check(m.workspace.string("activeFigureId")=="agent-target","preview preserves the agent active edit target")
  m.zoomFigure(1.25);check(m.figureZoom==1.25,"background task does not block figure zoom")
  m.setFocusMode("chat");check(m.focusMode=="chat" && !m.previewingFigure,"return to chat is immediate and clears only local preview")
  m.cancel();m.select(Entry(raw:["id":"next","title":"B"]));awaitNavigation()
  let cancelData=try JSONSerialization.jsonObject(with:Data(contentsOf:fixture.appendingPathComponent("cancelled.json"))) as! [String:Any]
  check(cancelData.string("id")=="task-a","stop captures exact chat even if navigation follows immediately")
  check(m.draft=="B 的下一条草稿","switching chats restores the unsent draft")
  Task{_ = try? await m.call("finishMockTasks")}
  let deadline=Date(timeIntervalSinceNow:5)
  while !m.runningChats.isEmpty && Date()<deadline{RunLoop.current.run(until:Date(timeIntervalSinceNow:0.03))};settle(host)
  check(m.runningChats.isEmpty,"completion releases task controls and removes provisional text")
  check(m.selectedID=="next" && m.draft=="B 的下一条草稿" && m.focusMode=="chat","late replies never navigate or discard the current draft")
  check(m.workspaces.contains{$0.id=="task-a" && $0.title=="Completed task-a"},"offscreen task completion updates only its sidebar summary")

  // Failure recovery never automatically repeats a possibly partially completed task.
  m.apply(["id":"failed-send","title":"Failure","messages":[]]);m.draft="需要找回的原指令";m.selectedReferences=[Entry(raw:["id":"original-ref","title":"原引用"])];m.send();m.draft="用户新输入的草稿"
  let failureDeadline=Date(timeIntervalSinceNow:4)
  while m.currentChatRunning && Date()<failureDeadline{RunLoop.current.run(until:Date(timeIntervalSinceNow:0.03))};settle(host)
  check(m.recoverablePrompt=="需要找回的原指令" && m.draft=="用户新输入的草稿","failed send retains original request without overwriting newer typing")
  m.apply(["id":"other-chat","title":"Other","messages":[]]);check(m.recoverablePrompt==nil,"failed prompt stays scoped to originating chat")
  m.apply(["id":"failed-send","title":"Failure","messages":[]]);m.recoverPrompt()
  check(m.draft=="用户新输入的草稿\n\n需要找回的原指令" && m.recoverablePrompt==nil,"explicit recovery appends instruction to existing draft without sending")
  check(m.selectedReferences.contains{$0.id=="original-ref"},"recovery retains original data references")
  let failureCalls=try JSONSerialization.jsonObject(with:Data(contentsOf:fixture.appendingPathComponent("calls.json"))) as! [String]
  check(failureCalls.filter{$0=="chat"}.count==3,"failure recovery never resends automatically")

  m.apply(["id":"ended-supplement","title":"Completed while composing","messages":[]]);m.runningChats.insert(m.selectedID)
  m.draft="补充这张图片";m.selectedReferences=[retained];m.send()
  let newer=Entry(raw:["id":"newer-image","kind":"image","title":"Newer image"])
  m.draft="这段是新草稿";m.selectedReferences=[newer]
  let supplementDeadline=Date(timeIntervalSinceNow:4)
  while m.supplementSending && Date()<supplementDeadline{RunLoop.current.run(until:Date(timeIntervalSinceNow:0.03))}
  check(m.recoverablePrompt=="补充这张图片" && m.draft=="这段是新草稿" && m.selectedReferences.first?.id==newer.id,
        "a late supplement rejection keeps the newer draft and its image intact")
  m.runningChats.remove(m.selectedID);m.recoverPrompt()
  check(m.selectedReferences.map(\.id)==[newer.id,retained.id] && m.draft.contains("补充这张图片"),"a declined supplement is recoverable with its image")
  let afterSupplement=try JSONSerialization.jsonObject(with:Data(contentsOf:fixture.appendingPathComponent("calls.json"))) as! [String]
  check(afterSupplement.filter{$0=="chat"}.count==3,"a declined supplement never sends newer typing as a new chat")

  m.settings=["networkMode":"offline"]
  m.setNetworkMode("cloud",cloudConsent:true)
  let policyDeadline=Date(timeIntervalSinceNow:4)
  while m.settingsWorking && Date()<policyDeadline{RunLoop.current.run(until:Date(timeIntervalSinceNow:0.03))}
  let policy=try JSONSerialization.jsonObject(with:Data(contentsOf:fixture.appendingPathComponent("network-policy.json"))) as! [String:Any]
  check(!m.offline && policy.string("networkMode")=="cloud" && policy.int("cloudConsentVersion")==1,"cloud mode forwards the explicit consent version to the core")
  m.apiKey="synthetic-test-only";m.saveKeyFile()
  let settingsDeadline=Date(timeIntervalSinceNow:4)
  while m.settingsWorking && Date()<settingsDeadline{RunLoop.current.run(until:Date(timeIntervalSinceNow:0.03))}
  check(m.error=="Synthetic settings save failure" && m.apiKey=="synthetic-test-only" && !m.settingsWorking,"failed settings save keeps input for correction and exposes actionable error")
  m.apiKey="";m.error=nil
  m.example(Entry(raw:["id":"example","title":"Example"]))
  let exampleDeadline=Date(timeIntervalSinceNow:4)
  while m.busy && Date()<exampleDeadline{RunLoop.current.run(until:Date(timeIntervalSinceNow:0.03))}
  check(m.focusMode=="chart","explicit example selection opens its result directly")
  m.focusMode="chat";m.apply(["id":"empty-release","title":"新聊天","messages":[]]);settle(host)
  try snapshot().write(to:out.appendingPathComponent("empty-state-release.png"))
  m.search="no-such-chat";settle(host);try snapshot().write(to:out.appendingPathComponent("search-empty-release.png"));m.search=""
  // Render actual settings content with a local, non-secret failure.
  m.settings=["preferences":["providerSharksEnabled":false],"configuredProviders":["deepseek"],"keyFile":["path":"/local/test/model-keys.json","configuredProviders":["deepseek"]],"modelOptions":["providers":[["id":"deepseek","title":"DeepSeek"]]]]
  let settingsHost=NSHostingView(rootView:SettingsView(handoffTask:nil).environmentObject(m).frame(width:650,height:550));settingsHost.frame=NSRect(x:0,y:0,width:650,height:550);settle(settingsHost)
  m.error="无法保存设置，请检查数据文件夹的访问权限。";settle(settingsHost)
  let settingsImage=settingsHost.bitmapImageRepForCachingDisplay(in:settingsHost.bounds)!;settingsHost.cacheDisplay(in:settingsHost.bounds,to:settingsImage);try settingsImage.representation(using:.png,properties:[:])!.write(to:out.appendingPathComponent("settings-error-release.png"))
  m.error=nil;m.settings=["preferences":["providerSharksEnabled":false]]
  let compactHost=NSHostingView(rootView:WorkspaceView(connectsToCore:false).environmentObject(m).frame(width:560,height:540));compactHost.frame=NSRect(x:0,y:0,width:560,height:540);settle(compactHost)
  check(sidebarEdge(compactHost)==nil && editor(compactHost) != nil,"compact window gives chat the full width until the sidebar is requested")
  let compactImage=compactHost.bitmapImageRepForCachingDisplay(in:compactHost.bounds)!;compactHost.cacheDisplay(in:compactHost.bounds,to:compactImage);try compactImage.representation(using:.png,properties:[:])!.write(to:out.appendingPathComponent("compact-release.png"))
  let planID="chatgpt:gpt-6.2-sol"
  let priorModel=m.model,priorSettings=m.settings
  m.model=planID
  m.settings=["configuredProviders":["chatgpt"],"model":planID,"hasApiKey":true,
    "chatGPT":["activeID":"fixture","accounts":[["id":"fixture","label":"Demo","connected":true]]],
    "modelOptions":["providers":[["id":"chatgpt","title":"ChatGPT 套餐"]],"models":[["id":planID,"title":"GPT-6.2-Sol","provider":"chatgpt","efforts":["none"]]]]]
  settle(host)
  check(m.modelTitle=="GPT-6.2-Sol" && m.providerID=="chatgpt","selected subscription model is distinct from API models")
  try snapshot().write(to:out.appendingPathComponent("subscription-home.png"))
  m.showingSettings=true;settle(host)
  try snapshot().write(to:out.appendingPathComponent("subscription-settings.png"))
  m.showingSettings=false;m.model=priorModel;m.settings=priorSettings;settle(host)
  let pdfData=NSMutableData()
  var pdfRect=CGRect(x:0,y:0,width:600,height:800)
  let consumer=CGDataConsumer(data:pdfData)!
  let context=CGContext(consumer:consumer,mediaBox:&pdfRect,nil)!
  context.beginPDFPage(nil);NSGraphicsContext.saveGraphicsState();NSGraphicsContext.current=NSGraphicsContext(cgContext:context,flipped:false)
  NSAttributedString(string:"Electrochemical stability improves.\nThe grain-boundary resistance decreases.\nCurrent: -1.20 A.\nFrequency bins: 12 34.",attributes:[.font:NSFont.systemFont(ofSize:14)]).draw(at:NSPoint(x:40,y:600))
  NSGraphicsContext.restoreGraphicsState();context.endPDFPage();context.closePDF()
  let pdf=PDFDocument(data:pdfData as Data)!,page=pdf.page(at:0)!
  check(PDFQuoteLocator.selection(page:page,quote:"The grain boundary resistance decreases.") != nil,"citation locates normalized source across hyphen and spacing differences")
  check(PDFQuoteLocator.selection(page:page,quote:"Completely unrelated scientific conclusion") == nil,"citation never invents a highlight for unmatched text")
  check(PDFQuoteLocator.selection(page:page,quote:"Current: 1.20 A.") == nil,"quote normalization preserves signed measurements")
  check(PDFQuoteLocator.selection(page:page,quote:"Frequency bins: 1234.") == nil,"quote normalization does not join separate numeric cells")
  let evidencePDF=LiteraturePDFPreview.PreviewView(frame:NSRect(x:0,y:0,width:500,height:500));evidencePDF.pdf.document=pdf
  var publishedSelection:LiteraturePDFPreview.Selection?
  evidencePDF.onSelectionChanged={publishedSelection=$0}
  evidencePDF.pdf.setCurrentSelection(PDFQuoteLocator.selection(page:page,quote:"The grain boundary resistance decreases."),animate:false)
  settle(evidencePDF)
  check(publishedSelection?.page==1 && publishedSelection?.text.contains("resistance")==true,"PDF selection publishes the physical page and actual source text")
  evidencePDF.pdf.clearSelection()
  settle(evidencePDF)
  check(publishedSelection==nil,"clearing PDF selection restores the page citation action")
  let reordered=PDFQuoteLocator.match(page:page,quote:"The grain-boundary resistance decreases. Electrochemical stability improves.")
  check(reordered?.isPartial==true && reordered?.selection.pages==[page],"citation supports reordered PDF blocks with an explicit partial match on one page")
  let saveModel=NotebookModel();var saveCount=0;var durable:[String:Any]=["id":"save-test","revision":1,"payload":["name":"Test","notes":"Original","status":"planned","experimentDate":"2026-11-06","researchLinks":[]]]
  saveModel.projectID="p";saveModel.accept(durable)
  saveModel.call={method,args in
    if method=="notebookState" {return ["projects":[],"records":[durable]]}
    saveCount+=1
    let submitted=args.object("payload")
    try await Task.sleep(nanoseconds:80_000_000)
    durable=["id":"save-test","revision":saveCount+1,"payload":submitted]
    return durable
  }
  saveModel.edit("notes","First draft");saveModel.run{try await saveModel.save()}
  Task{try await Task.sleep(nanoseconds:30_000_000);saveModel.edit("notes","Typed during save")}
  let saveDeadline=Date(timeIntervalSinceNow:3)
  while saveModel.busy && Date()<saveDeadline{RunLoop.current.run(until:Date(timeIntervalSinceNow:0.03))}
  check(!saveModel.dirty && durable.object("payload").string("notes")=="Typed during save" && saveCount==2,"autosave retains typing received while an earlier revision is being saved")
  saveModel.call={_,_ in throw NSError(domain:"Synthetic",code:1,userInfo:[NSLocalizedDescriptionKey:"保存失败"])}
  saveModel.edit("notes","Retained failed draft");saveModel.run{try await saveModel.save()}
  while saveModel.busy && Date()<saveDeadline{RunLoop.current.run(until:Date(timeIntervalSinceNow:0.03))}
  check(saveModel.dirty && !saveModel.issue.isEmpty && saveModel.payload.string("notes")=="Retained failed draft","failed autosave retains unsaved text and exposes error")
  let richController=NotebookEditorController(),richView=NSTextView(frame:NSRect(x:0,y:0,width:600,height:400))
  richView.isRichText=true;richView.string="Observation with source";richView.font=NSFont.systemFont(ofSize:15);richView.setSelectedRange(NSRange(location:0,length:11));richController.editor=richView;richController.format("bold")
  let richFont=richView.textStorage!.attribute(.font,at:0,effectiveRange:nil) as! NSFont
  check(NSFontManager.shared.traits(of:richFont).contains(.boldFontMask) && richView.string=="Observation with source","notebook bold formats selected text without changing scientific content")
  let rtfData=try richView.textStorage!.data(from:NSRange(location:0,length:richView.string.utf16.count),documentAttributes:[.documentType:NSAttributedString.DocumentType.rtf])
  let restoredRich=try NSAttributedString(data:rtfData,options:[.documentType:NSAttributedString.DocumentType.rtf],documentAttributes:nil)
  check(restoredRich.string==richView.string && NSFontManager.shared.traits(of:restoredRich.attribute(.font,at:0,effectiveRange:nil) as! NSFont).contains(.boldFontMask),"notebook rich formatting survives RTF round trip while preserving plain context")
  richView.setSelectedRange(NSRange(location:richView.string.utf16.count,length:0));richController.insertTable(rows:3,columns:3)
  var tableCells=0
  richView.textStorage!.enumerateAttribute(.paragraphStyle,in:NSRange(location:0,length:richView.string.utf16.count)){value,_,_ in if let style=value as? NSParagraphStyle,!style.textBlocks.isEmpty{tableCells+=1}}
  check(tableCells==9,"notebook inserts nine genuinely editable native table cells")
  let tableData=try richView.textStorage!.data(from:NSRange(location:0,length:richView.string.utf16.count),documentAttributes:[.documentType:NSAttributedString.DocumentType.rtf])
  let tableRoundTrip=try NSAttributedString(data:tableData,options:[.documentType:NSAttributedString.DocumentType.rtf],documentAttributes:nil)
  var recoveredCells=0;tableRoundTrip.enumerateAttribute(.paragraphStyle,in:NSRange(location:0,length:tableRoundTrip.length)){value,_,_ in if let style=value as? NSParagraphStyle,!style.textBlocks.isEmpty{recoveredCells+=1}}
  check(recoveredCells==9,"table geometry and content survive saving and reopening RTF")
  richView.string="Step one";richView.setSelectedRange(NSRange(location:0,length:0));richController.format("check");richController.format("check")
  check(richView.string=="☑ Step one","notebook checklist toggles completion without changing step wording")
  richView.string="Reference card";richView.setSelectedRange(NSRange(location:richView.string.utf16.count,length:0));richController.insertReference(id:"data-stable-id",title:"原始循环数据")
  let cardData=try richView.textStorage!.data(from:NSRange(location:0,length:richView.string.utf16.count),documentAttributes:[.documentType:NSAttributedString.DocumentType.rtf])
  let card=try NSAttributedString(data:cardData,options:[.documentType:NSAttributedString.DocumentType.rtf],documentAttributes:nil)
  var cardURL="";card.enumerateAttribute(.link,in:NSRange(location:0,length:card.length)){value,_,_ in if let url=value as? URL{cardURL=url.absoluteString}else if let value=value as? String{cardURL=value}}
  check(card.string.contains("原始循环数据") && cardURL=="research-note://resource/data-stable-id","inline resource card preserves the stable reference through RTF saving")
  check(richView.typingAttributes[.link]==nil,"typing after an inserted resource card does not inherit its link")
  let notebook=m.notebook
  notebook.projects=[Entry(raw:["id":"eln-project","kind":"project","payload":["name":"界面验收 · 合成记录"]])];notebook.projectID="eln-project"
  let note:[String:Any]=["id":"eln-record","kind":"experiment","revision":3,"updated_at":"2026-11-06","payload":["name":"高电压循环后的界面观察","experimentDate":"2026-11-06","status":"running","notes":"目的\n观察循环条件变化与界面结构的关系。\n\n操作步骤\n1. 记录样品编号与测试条件。\n2. 保存原始表征数据。\n\n观察与结果\n此为合成验收内容，不代表真实实验结论。","researchLinks":[["kind":"literature","title":"参考文献 · 合成来源"]]]]
  notebook.records=[Entry(raw:note)];notebook.accept(note)
  for width in [1180,650]{let view=NSHostingView(rootView:NotebookView(n:notebook).environmentObject(m).frame(width:CGFloat(width),height:760));view.frame=NSRect(x:0,y:0,width:width,height:760);settle(view);let bitmap=view.bitmapImageRepForCachingDisplay(in:view.bounds)!;view.cacheDisplay(in:view.bounds,to:bitmap);try bitmap.representation(using:.png,properties:[:])!.write(to:out.appendingPathComponent("notebook-\(width).png"))}
  let listNote=notebook.selectedID;notebook.selectedID=""
  let listHost=NSHostingView(rootView:NotebookView(n:notebook).environmentObject(m).preferredColorScheme(.light).frame(width:1180,height:760));listHost.frame=NSRect(x:0,y:0,width:1180,height:760);settle(listHost);let listBitmap=listHost.bitmapImageRepForCachingDisplay(in:listHost.bounds)!;listHost.cacheDisplay(in:listHost.bounds,to:listBitmap);try listBitmap.representation(using:.png,properties:[:])!.write(to:out.appendingPathComponent("notebook-list.png"));notebook.selectedID=listNote
  check(notebook.entries.count==1,"notebook lists experiment records independently from chat navigation")
  notebook.query="no match";check(notebook.entries.isEmpty,"notebook search filters body and title locally");notebook.query=""
  let scoped=NotebookModel();var failSave=false;var failLoad=false
  var scopedRecords:[String:[String:Any]]=["project-a":["id":"record-a","project_id":"project-a","kind":"experiment","revision":1,"payload":["name":"A","notes":"Original A","entryType":"entry","status":"planned","experimentDate":"2026-11-07","researchLinks":[]]],"project-b":["id":"record-b","project_id":"project-b","kind":"experiment","revision":1,"payload":["name":"B","notes":"Original B","entryType":"entry","status":"planned","experimentDate":"2026-11-07","researchLinks":[]]]]
  scoped.call={method,args in
    let project=args.string("project_id")
    if method=="notebookSave"{if failSave{throw NSError(domain:"Fixture",code:1,userInfo:[NSLocalizedDescriptionKey:"Synthetic save conflict"])};var updated=scopedRecords[project]!;updated["revision"]=updated.int("revision")+1;updated["payload"]=args.object("payload");scopedRecords[project]=updated;return updated}
    if failLoad && project=="project-b"{throw NSError(domain:"Fixture",code:2,userInfo:[NSLocalizedDescriptionKey:"Synthetic unavailable project"])}
    return ["projects":[["id":"project-a","payload":["name":"A"]],["id":"project-b","payload":["name":"B"]]],"records":scopedRecords[project].map{[$0]} ?? []]
  }
  func awaitNotebook(){let end=Date(timeIntervalSinceNow:3);while scoped.busy && Date()<end{RunLoop.current.run(until:Date(timeIntervalSinceNow:0.02))}}
  scoped.accept(scopedRecords["project-a"]!);scoped.query="Updated A";scoped.edit("notes","Updated A before switching");scoped.openProject("project-b");awaitNotebook()
  check(scoped.projectID=="project-b" && scopedRecords["project-a"]!.object("payload").string("notes")=="Updated A before switching","project switching saves the source record before changing scope")
  check(scoped.query.isEmpty,"a different project does not inherit the previous project's search filter")
  scoped.accept(scopedRecords["project-b"]!);scoped.openProject("project-a");awaitNotebook()
  check(scoped.selectedID=="record-a" && scoped.payload.string("notes")=="Updated A before switching","returning to a project restores its selected record and saved content")
  check(scoped.query=="Updated A","returning to a project restores its own search filter")
  failLoad=true;scoped.openProject("project-b");awaitNotebook();check(scoped.projectID=="project-a" && scoped.selectedID=="record-a" && scoped.query=="Updated A","failed target-project loading preserves the current record and scope");failLoad=false
  failSave=true;scoped.edit("notes","Unsaved conflict must remain");scoped.openProject("project-b");awaitNotebook()
  check(scoped.projectID=="project-a" && scoped.dirty && !scoped.issue.isEmpty && scoped.payload.string("notes")=="Unsaved conflict must remain","failed save prevents project navigation and retains the editable draft")
  let restoredWorkspace=WorkspaceModel();restoredWorkspace.bridge=bridge
  var reloadDone=false,reloadIssue=""
  Task{do{try await restoredWorkspace.reload()}catch{reloadIssue=error.localizedDescription};reloadDone=true}
  let reloadDeadline=Date(timeIntervalSinceNow:3)
  while !reloadDone && Date()<reloadDeadline{RunLoop.current.run(until:Date(timeIntervalSinceNow:0.02))}
  check(reloadDone && reloadIssue.isEmpty && restoredWorkspace.selectedID=="research-restored" && restoredWorkspace.workspace.string("researchProjectId")=="research-scope","startup restores chat context without silently filtering all history and collections")
  // Notebook navigation is local; Home retains all history and its open document.
  restoredWorkspace.workspaces.append(Entry(raw:["id":"legacy","title":"Legacy history"]))
  restoredWorkspace.notebook.call={method,args in try await restoredWorkspace.call(method,args)}
  restoredWorkspace.draft="Keep this draft";restoredWorkspace.figurePreview=["figureId":"kept"]
  let selectedBeforeNotebook=restoredWorkspace.selectedID
  restoredWorkspace.notebook.openProject("different-notebook-project")
  let notebookDeadline=Date(timeIntervalSinceNow:3)
  while restoredWorkspace.notebook.busy && Date()<notebookDeadline{RunLoop.current.run(until:Date(timeIntervalSinceNow:0.02))}
  check(restoredWorkspace.workspaces.contains{$0.id=="legacy"} && restoredWorkspace.selectedID==selectedBeforeNotebook && restoredWorkspace.draft=="Keep this draft" && restoredWorkspace.figurePreview.string("figureId")=="kept","notebook project navigation preserves all Home history, open figure and draft")
  m.apply(["id":"delete-current","title":"Keep current document","messages":[["id":"kept-message","role":"assistant","text":"Keep this response"]]])
  m.workspaces=[Entry(raw:["id":"delete-current","title":"Keep current document","updatedAt":3]),Entry(raw:["id":"delete-other","title":"Disposable chat","updatedAt":2]),Entry(raw:["id":"delete-next","title":"Next chat","updatedAt":1])]
  m.draft="Delete must preserve my draft";m.figurePreview=["figureId":"kept-figure"];m.focusMode="chat";settle(host)
  let editorBeforeDelete=editor(host)
  var workspaceChanges=0,emptyPublications=0
  let deletionObserver=m.$workspace.dropFirst().sink{v in workspaceChanges+=1;if v.string("id").isEmpty{emptyPublications+=1}}
  func callsRecorded() throws->[String]{try JSONSerialization.jsonObject(with:Data(contentsOf:fixture.appendingPathComponent("calls.json"))) as! [String]}
  let callsBeforeDelete=try callsRecorded().count
  m.delete(Entry(raw:["id":"delete-other"]),figure:false);settle(host)
  check(m.navigating && !m.busy && m.selectedID=="delete-current","pending deletion does not dim or blank the current document")
  awaitNavigation()
  check(m.selectedID=="delete-current" && m.draft=="Delete must preserve my draft" && m.figurePreview.string("figureId")=="kept-figure" && m.focusMode=="chat","deleting a different chat preserves current figure, focus and draft")
  check(workspaceChanges==0 && editor(host)===editorBeforeDelete,"inactive deletion never republishes the document or replaces its editor")
  check(Array(try callsRecorded().dropFirst(callsBeforeDelete))==["deleteSession"],"inactive deletion makes no bootstrap, catalog or context reload")
  check(!m.workspaces.contains{$0.id=="delete-other"} && m.trashedWorkspaces.contains{$0.id=="trash-delete-other"},"deletion updates only the sidebar item and recoverable trash entry")
  m.delete(Entry(raw:["id":"delete-current"]),figure:false);awaitNavigation()
  check(m.selectedID=="delete-next" && emptyPublications==0,"current deletion commits the next chat without an empty document frame")
  check(editor(host)===editorBeforeDelete,"current deletion retains the native composer")
  m.apply(["id":"delete-failure","title":"Failure test","messages":[]]);m.draft="Still here"
  m.delete(Entry(raw:["id":"delete-failure"]),figure:false);awaitNavigation()
  check(m.selectedID=="delete-failure" && m.draft=="Still here" && m.error != nil && m.workspaces.contains{$0.id=="delete-failure"},"failed deletion leaves the original selection, draft and list intact")
  m.apply(["id":"delete-last","title":"Last chat","messages":[]]);m.workspaces=[Entry(raw:m.workspace)]
  m.delete(Entry(raw:["id":"delete-last"]),figure:false);awaitNavigation()
  check(m.selectedID=="replacement" && !m.workspaces.contains{$0.id=="delete-last"} && emptyPublications==0,"deleting the final draft prepares a distinct replacement without clearing the UI")
  withExtendedLifetime(deletionObserver){}
  m.apply(["id":"edit-only","title":"Edit history","messages":[["id":"edit-source","role":"user","text":"Original instruction",
    "attachments":[["id":"historical-image","name":"Evidence.png","thumbnail":"/historical/Evidence.png"]]]]])
  m.draft="Unsent draft";m.selectedReferences=[retained];let editSource=m.messages[0];m.editPrompt(editSource)
  check(m.editingPreviousPrompt && m.draft=="Original instruction" && m.messages[0].raw.string("text")=="Original instruction","editing a previous prompt opens a draft without rewriting saved history")
  check(m.selectedReferences.first?.id=="historical-image" && m.selectedReferences.first?.kind=="image","editing restores the recorded image instead of the unrelated draft image")
  m.draft="Revised instruction";m.cancelPromptEdit()
  check(!m.editingPreviousPrompt && m.draft=="Unsent draft" && m.selectedReferences.first?.id==retained.id,
        "cancelling prompt editing restores the pre-existing unsent draft and image")
  m.settings=["configuredProviders":["deepseek"],"preferences":["providerSharksEnabled":false]]
  m.apply(["id":"late-refresh","title":"Late refresh","messages":[]]);m.draft="First request";m.send()
  RunLoop.current.run(until:Date(timeIntervalSinceNow:0.3));settle(host)
  check(!m.currentChatRunning && m.messages.last?.raw.string("text")=="Already finished","saved answer unlocks sending before a stalled reference refresh")
  m.draft="Second request";m.send();RunLoop.current.run(until:Date(timeIntervalSinceNow:0.15))
  check(m.currentChatRunning,"another request starts while the previous auxiliary refresh is pending")
  Task{_ = try? await m.call("releaseRefresh")};RunLoop.current.run(until:Date(timeIntervalSinceNow:0.3))
  check(m.currentChatRunning,"late cleanup from the first reply cannot unlock the second request")
  Task{_ = try? await m.call("finishMockTasks")};let lateDeadline=Date(timeIntervalSinceNow:3)
  while m.currentChatRunning && Date()<lateDeadline{RunLoop.current.run(until:Date(timeIntervalSinceNow:0.02))}
  check(!m.currentChatRunning,"second request releases its own sending state")
  m.apply(["id":"stalled-recovery","title":"Stalled recovery","messages":[]]);m.draft="Keep rejected prompt";m.send()
  RunLoop.current.run(until:Date(timeIntervalSinceNow:0.3));settle(host)
  check(!m.currentChatRunning && m.recoverablePrompt=="Keep rejected prompt" && m.error != nil,"failed send unlocks and retains the prompt before stalled recovery reads")
  var disconnected=false;bridge.onDisconnect={_ in disconnected=true}
  Task{_ = try? await m.call("exitFixture")}
  let disconnectDeadline=Date(timeIntervalSinceNow:3)
  while !disconnected && Date()<disconnectDeadline{RunLoop.current.run(until:Date(timeIntervalSinceNow:0.03))}
  check(disconnected,"unexpected core exit notifies UI so reconnect action can be offered")

  window.contentView=nil;window.close()
  let batteryNotebook=NotebookModel()
  batteryNotebook.batteryCatalog=try JSONSerialization.jsonObject(with:Data(contentsOf:URL(fileURLWithPath:FileManager.default.currentDirectoryPath+"/resources/toolpacks/battery/catalog.json"))) as! [String:Any]
  batteryNotebook.projectID="synthetic-battery"
  let batteryCard=batteryNotebook.batteryCatalog.objects("cards").first{$0.string("id")=="cv"}!
  let blankCard=BatteryResearchKit.cardText(batteryCard,values:[:])
  check(blankCard.contains("[待填写]") && !blankCard.contains("0.1 mV/s"),"battery cards preserve missing values without inventing measurements")
  let filledCard=BatteryResearchKit.cardText(batteryCard,values:["f0":"Synthetic cell A","f3":"10 mV/s"])
  check(filledCard.contains("Synthetic cell A") && filledCard.contains("10 mV/s"),"card insertion retains the user's actual conditions")
  for initialPage in ["cards","tools"] {
    let host=NSHostingView(rootView:BatteryResearchKit(n:batteryNotebook,initialPage:initialPage).preferredColorScheme(.light))
    host.frame=NSRect(x:0,y:0,width:850,height:660);settle(host)
    let bitmap=host.bitmapImageRepForCachingDisplay(in:host.bounds)!;host.cacheDisplay(in:host.bounds,to:bitmap)
    try bitmap.representation(using:.png,properties:[:])!.write(to:out.appendingPathComponent("battery-"+initialPage+".png"))
  }
  try JSONSerialization.data(withJSONObject:["passed":checks.count,"checks":checks,"failures":failures,"modelCalls":0,"GUIAcceptance":false],options:.prettyPrinted).write(to:out.appendingPathComponent("chat-presentation-tests.json"))
  print("Passed \(checks.count) native chat presentation checks");if !failures.isEmpty{exit(1)}
 }
}
