import AppKit
import SwiftUI
import UniformTypeIdentifiers

// Editable, optional subtemplates. Research identity changes recommendations only.
struct BatteryResearchKit: View {
  @ObservedObject var n: NotebookModel
  var insert: ((String, [String:Any]) -> Void)?
  @Environment(\.dismiss) private var dismiss
  @State private var page = "cards"
  @State private var direction = "general"
  @State private var role = "general"
  @State private var query = ""
  @State private var chosen = ""
  @State private var values: [String:String] = [:]
  @State private var message = ""
  @State private var saving = false
  init(n:NotebookModel,insert:((String,[String:Any])->Void)?=nil,initialPage:String="cards") {self.n=n;self.insert=insert;_page=State(initialValue:initialPage)}
  private var catalog: [String:Any] { n.batteryCatalog }
  private var cards: [[String:Any]] {
    catalog.objects("cards").filter{query.isEmpty || ($0.string("title")+$0.string("hint")+$0.string("group")).localizedCaseInsensitiveContains(query)}.sorted{score($0)>score($1)}
  }
  private var selected: [String:Any] {catalog.objects("cards").first{$0.string("id")==chosen} ?? [:]}
  private func score(_ card:[String:Any])->Int {
    ((card["directions"] as? [String] ?? []).contains(direction) ? 2:0)+((card["roles"] as? [String] ?? []).contains(role) ? 1:0)
  }
  var body: some View {
    VStack(spacing:0) {
      HStack {Text("电池研究工具").font(.system(size:21,weight:.semibold));Spacer();Button("完成"){dismiss()}.keyboardShortcut(.cancelAction)}.padding(22)
      Picker("内容",selection:$page){Text("记录卡片").tag("cards");Text("分析工具").tag("tools")}.pickerStyle(.segmented).labelsHidden().padding(.horizontal,22).padding(.bottom,16)
      Divider()
      if page=="tools" {BatteryToolPanel(n:n,openRecord:{dismiss()})}
      else {
        HStack(spacing:16) {
          Picker("研究方向",selection:$direction){ForEach(catalog.objects("directions"),id:\.stringID){v in Text(v.string("title")).tag(v.string("id"))}}
          Picker("研究身份",selection:$role){ForEach(catalog.objects("roles"),id:\.stringID){v in Text(v.string("title")).tag(v.string("id"))}}
          Button("记住偏好"){remember()}.disabled(saving)
        }.padding(18)
        if !message.isEmpty{Text(message).font(.caption).foregroundStyle(Ink.muted).padding(.bottom,8)}
        HSplitView {
          VStack(spacing:12) {
            TextField("搜索卡片",text:$query).textFieldStyle(.roundedBorder).padding(.horizontal,14).padding(.top,14)
            ScrollView {LazyVStack(spacing:6){ForEach(cards,id:\.stringID){card in
              Button{chosen=card.string("id");values=[:]}label:{VStack(alignment:.leading,spacing:5){HStack{Text(card.string("title")).fontWeight(.medium);Spacer();if score(card)>0{Text("推荐").font(.system(size:10)).foregroundStyle(Ink.accent)}};Text(card.string("hint")).font(.caption).foregroundStyle(Ink.muted).fixedSize(horizontal:false,vertical:true)}.padding(12).frame(maxWidth:.infinity,alignment:.leading).background(chosen==card.string("id") ? Ink.accent.opacity(0.1):Color.clear,in:RoundedRectangle(cornerRadius:9)).contentShape(Rectangle())}.buttonStyle(.plain)
            }}.padding(.horizontal,8).padding(.bottom,16)}
          }.frame(minWidth:220,idealWidth:250,maxWidth:310)
          VStack(alignment:.leading,spacing:0){
            if selected.isEmpty{VStack(spacing:12){Image(systemName:"rectangle.stack").font(.system(size:30)).foregroundStyle(Ink.muted);Text("选择一张卡片开始").font(.headline);Text("可填写已有信息，也可先插入空白字段。所有内容都能继续编辑。").foregroundStyle(Ink.muted).multilineTextAlignment(.center)}.frame(maxWidth:.infinity,maxHeight:.infinity).padding(32)}
            else {
              ScrollView{VStack(alignment:.leading,spacing:16){Text(selected.string("title")).font(.system(size:22,weight:.semibold));Text(selected.string("hint")).font(.caption).foregroundStyle(Ink.muted)
                ForEach(selected.objects("fields"),id:\.stringID){f in VStack(alignment:.leading,spacing:6){Text(f.string("label")).font(.system(size:12,weight:.medium));TextField(f.string("placeholder"),text:Binding(get:{values[f.string("id"),default:""]},set:{values[f.string("id")]=$0}),axis:.vertical).lineLimit(1...4).textFieldStyle(.roundedBorder)}}
              }.padding(24)}
              Divider();HStack{Text("未填写项会保留为空白提示").font(.caption).foregroundStyle(Ink.muted);Spacer();Button(insert == nil ? "创建记录":"插入当前位置"){apply()}.buttonStyle(StudioButton(primary:true)).disabled(saving || n.projectID.isEmpty)}.padding(18)
            }
          }.frame(minWidth:380,maxWidth:.infinity)
        }
      }
    }.frame(maxWidth:850,maxHeight:.infinity,alignment:.topLeading).background(Ink.canvas).foregroundStyle(Ink.text)
      .onAppear{let p=n.batteryProfile;direction=p.string("direction","general");role=p.string("role","general")}
  }
  private func remember(){
    saving=true;message=""
    Task{defer{saving=false};do{try await n.saveBatteryProfile(direction:direction,role:role,enabled:n.batteryProfile["enabled"] as? Bool ?? true);message="已记住此数据库偏好；所有卡片仍可使用"}catch{message=error.localizedDescription}}
  }
  private func apply(){
    let text=Self.cardText(selected,values:values)
    let source:[String:Any]=["pack":"battery","version":catalog.string("version"),"card":chosen,"direction":direction,"role":role]
    if let insert{insert(text,source);dismiss();return}
    saving=true;message=""
    Task{defer{saving=false};do{try await n.save();let r=try await n.rpc("notebookSave",["project_id":n.projectID,"payload":["name":selected.string("title"),"entryType":"entry","folder":n.folder,"status":"planned","experimentDate":NotebookModel.today,"notes":text,"researchLinks":[],"researchCards":[source]]]);n.accept(r);try await n.load();dismiss()}catch{message=error.localizedDescription}}
  }
  static func cardText(_ card:[String:Any],values:[String:String])->String {
    "\n"+card.string("title")+"\n"+card.objects("fields").map{f in let value=values[f.string("id"),default:""].trimmingCharacters(in:.whitespacesAndNewlines);return f.string("label")+"："+(value.isEmpty ? "[待填写]":value)}.joined(separator:"\n")+"\n\n"
  }
}

// JSON IDs are stable across catalog updates; no positional identity.
private extension Dictionary where Key==String,Value==Any {var stringID:String{string("id")}}

struct BatteryToolPanel: View {
  @EnvironmentObject private var workspace: WorkspaceModel
  @ObservedObject var n: NotebookModel
  var openRecord:(()->Void)? = nil
  @StateObject private var picker = NativeFilePicker()
  @State private var selected = ""
  @State private var options: [String:String] = [:]
  @State private var files: [URL] = []
  @State private var inputs: BatteryToolInputs?
  @State private var sampleID = ""
  private var columns: [String] { inputs?.columns ?? [] }
  private var plotOnly: Bool { selected == "eis" && options["circuit"] == "仅绘图" }
  @State private var results: [[String:Any]] = []
  @State private var failures: [String] = []
  @State private var error = ""
  @State private var running = false
  @State private var inspecting = false
  @State private var stopped = false
  @State private var progress = ""
  @State private var enlarged: String?
  @State private var generation = UUID()
  private var tools:[[String:Any]] {n.batteryCatalog.objects("tools")}
  private var tool:[String:Any] {tools.first{$0.string("id")==selected} ?? [:]}
  private var enabled:Bool {n.batteryProfile["enabled"] as? Bool ?? true}
  var body:some View {
    HSplitView {
      ScrollView{VStack(alignment:.leading,spacing:16){
        HStack{Text("电池研究包").fontWeight(.semibold);Spacer();Text("1.0").font(.caption).foregroundStyle(Ink.muted)}
        Toggle("在此数据库启用",isOn:Binding(get:{enabled},set:{setEnabled($0)})).disabled(running || n.projectID.isEmpty)
        Text("通用 Python 分析始终保留。以下工具在本机运行，不调用模型。").font(.caption).foregroundStyle(Ink.muted)
        ForEach(["电化学","结构表征","显微与取向"],id:\.self){category in
          Text(category).font(.system(size:11,weight:.semibold)).foregroundStyle(Ink.muted).padding(.top,8)
          ForEach(tools.filter{$0.string("category")==category},id:\.stringID){t in
            Button{choose(t)}label:{Label(t.string("title"),systemImage:t.string("icon")).frame(maxWidth:.infinity,alignment:.leading).padding(10).background(selected==t.string("id") ? Ink.accent.opacity(0.1):Color.clear,in:RoundedRectangle(cornerRadius:8))}.buttonStyle(.plain).disabled(running)
          }
        }
      }.padding(18)}.frame(minWidth:220,idealWidth:235,maxWidth:270)
      VStack(alignment:.leading,spacing:0){
        if tool.isEmpty{VStack(spacing:12){Image(systemName:"chart.xyaxis.line").font(.system(size:32)).foregroundStyle(Ink.muted);Text("选择分析工具").font(.headline);Text("选择文件 → 核对字段与单位 → 生成结果记录").font(.caption).foregroundStyle(Ink.muted)}.frame(maxWidth:.infinity,maxHeight:.infinity)}
        else{ScrollViewReader{scroll in ScrollView{VStack(alignment:.leading,spacing:18){
          Text(tool.string("title")).font(.system(size:23,weight:.semibold));Text(tool.string("summary")).foregroundStyle(Ink.muted)
          HStack{Text((tool["formats"] as? [String] ?? []).map{$0.uppercased()}.joined(separator:" · ")).font(.caption).foregroundStyle(Ink.muted);Spacer();Button("选择文件…"){selectFiles()}.disabled(running || inspecting || !enabled)}
          if !files.isEmpty{VStack(alignment:.leading,spacing:5){ForEach(files,id:\.self){file in Label(file.lastPathComponent,systemImage:"doc").font(.caption).lineLimit(1)};Text("同一批文件使用相同字段和参数，最多 12 个。").font(.caption).foregroundStyle(Ink.muted)}.padding(12).frame(maxWidth:.infinity,alignment:.leading).background(Ink.sidebar,in:RoundedRectangle(cornerRadius:8))}
          if inspecting{ProgressView("正在读取表头…").controlSize(.small)}
          if let inputs, !columns.isEmpty {
            Text("首个文件：\(inputs.preview.int("rows")) 行 · \(columns.count) 列").font(.caption).foregroundStyle(Ink.muted)
            if files.count == 1, let review = inputs.firstReview {
              BatteryEISSamplePicker(review: review, selection: $sampleID).disabled(running)
            }
          }
          ForEach(tool.objects("fields"),id:\.stringID){field in parameter(field)}
          Text(plotOnly ? BatteryToolInputs.plotDescription(options["imaginary"]) : tool.string("limits")).font(.caption).foregroundStyle(Ink.muted).fixedSize(horizontal:false,vertical:true)
          DisclosureGroup("方法与开源组件"){Text((plotOnly ? "Nyquist / Bode 实测数据绘图" : tool.string("engine"))+"\n版本、参数、原始文件校验与数值结果会随每次分析保存。完整许可随应用附带。").font(.caption).foregroundStyle(Ink.muted).textSelection(.enabled)}.font(.caption)
          if !error.isEmpty{Label(error,systemImage:"exclamationmark.circle").font(.caption).foregroundStyle(.orange).textSelection(.enabled)}
          if !progress.isEmpty{HStack{if running{ProgressView().controlSize(.small)};Text(progress).font(.caption);Spacer();if running{Button("停止后续"){stopped=true}.disabled(stopped)}}.id("analysis-results")}
          if !failures.isEmpty{VStack(alignment:.leading,spacing:5){ForEach(failures,id:\.self){Text($0).font(.caption).foregroundStyle(.orange)}}}
          ForEach(results.indices,id:\.self){index in resultCard(results[index])}
        }.padding(24)}.onChange(of:running){_,active in if !active && !progress.isEmpty{withAnimation{scroll.scrollTo("analysis-results",anchor:.top)}}}}
        Divider();HStack{Text(running ? "可关闭窗口，结果会继续保存":"结果会保存到当前数据库").font(.caption).foregroundStyle(Ink.muted);Spacer();Button(running ? "分析中…":"运行并保存结果"){run()}.buttonStyle(StudioButton(primary:true)).disabled(!canRun)}.padding(18)}
      }.frame(minWidth:420,maxWidth:.infinity)
    }.onAppear{if selected.isEmpty,let first=tools.first{choose(first)}}
      .workspacePage(isPresented:Binding(get:{enlarged != nil},set:{if !$0{enlarged=nil}})){if let enlarged{BatteryFigurePreview(path:enlarged)}}
  }
  private var canRun:Bool {
    enabled && !n.projectID.isEmpty && !running && !inspecting && inputs?.permits(sampleID) == true && tool.objects("fields").filter{$0.string("kind")=="column"}.allSatisfy{columns.contains(options[$0.string("id"),default:""])}
  }
  @ViewBuilder private func parameter(_ field:[String:Any])->some View {
    let key=field.string("id"),kind=field.string("kind")
    VStack(alignment:.leading,spacing:5){
      if kind=="column" || kind=="optional_column" {Picker(field.string("label"),selection:binding(key)){Text(kind=="column" ? "选择数据列":"不分组").tag("");ForEach(columns,id:\.self){Text($0).tag($0)}}}
      else if kind=="choice"{Picker(field.string("label"),selection:binding(key)){ForEach(field["options"] as? [String] ?? [],id:\.self){Text($0).tag($0)}}}
      else {HStack{Text(field.string("label"));Spacer();TextField("可留空",text:binding(key)).textFieldStyle(.roundedBorder).frame(width:150)}}
      if !field.string("help").isEmpty{Text(field.string("help")).font(.caption).foregroundStyle(Ink.muted)}
    }.font(.system(size:12)).disabled(running)
  }
  private func binding(_ key:String)->Binding<String>{Binding(get:{options[key,default:""]},set:{options[key]=$0})}
  private func choose(_ t:[String:Any]){generation=UUID();inspecting=false;selected=t.string("id");files=[];inputs=nil;sampleID="";results=[];failures=[];error="";progress="";options=Dictionary(uniqueKeysWithValues:t.objects("fields").map{($0.string("id"),$0.string("default"))})}
  private func selectFiles(){
    let presenting = generation
    picker.choose(configure:{p in p.title="选择 "+tool.string("title")+" 数据";p.canChooseDirectories=false;p.allowsMultipleSelection=true;p.allowedContentTypes=(tool["formats"] as? [String] ?? []).compactMap{UTType(filenameExtension:$0)}}){urls in
      guard presenting == generation else { return }
      let token = UUID(), name = selected
      generation = token; files = urls; inputs = nil; sampleID = ""
      error = ""; results = []; failures = []; progress = ""; inspecting = true
      for field in tool.objects("fields") where field.string("kind").contains("column") { options[field.string("id")] = "" }
      Task {
        do {
          let reviewed = try await BatteryToolInputs.inspect(urls, tool: name, snapshotRoot: workspace.dataRoot ?? FileManager.default.temporaryDirectory, notebook: n)
          guard token == generation else { return }
          inputs = reviewed
        } catch {
          guard token == generation else { return }
          self.error = error.localizedDescription
        }
        inspecting = false
      }
    }
  }
  private func setEnabled(_ value:Bool){Task{do{try await n.saveBatteryProfile(direction:n.batteryProfile.string("direction","general"),role:n.batteryProfile.string("role","general"),enabled:value)}catch{self.error=error.localizedDescription}}}
  private func run(){
    guard canRun, let inputs else{return};running=true;stopped=false;results=[];failures=[];error=""
    let files=inputs.files,settings=options,choice=sampleID,project=n.projectID,record=n.selectedID
    Task{defer{running=false};do{try await n.save();let revision=n.revision
      for (index,file) in files.enumerated(){
        if stopped{break};progress="正在处理 \(index+1) / \(files.count)："+file.lastPathComponent
        do {
          let result = try await inputs.run(file, selection: choice, options: settings, project: project,
                                            record: record, revision: revision, notebook: n)
          results.append(result)
        } catch{failures.append(file.lastPathComponent+"："+error.localizedDescription)}
      }
      progress="已保存 \(results.count) 个结果"+(failures.isEmpty ? "":"，\(failures.count) 个未完成")+(stopped ? "；已停止后续文件":"")
      try await n.load()
    }catch{self.error=error.localizedDescription}}
  }
  private func resultCard(_ result:[String:Any])->some View {
    VStack(alignment:.leading,spacing:10){
      HStack{Label(result.object("record").object("payload").string("name"),systemImage:"checkmark.circle").fontWeight(.medium);Spacer();Button("打开记录"){n.accept(result.object("record"));openRecord?()}.disabled(n.dirty || n.busy || running)}
      if let image=NSImage(contentsOfFile:result.string("previewPath")){Button{enlarged=result.string("previewPath")}label:{Image(nsImage:image).resizable().scaledToFit().frame(maxHeight:220)}.buttonStyle(.plain).help("放大查看图像")}
      if let description = result["sampleDescription"] as? String { Text(verbatim: description).font(.caption) }
      ForEach(result.object("report")["summary"] as? [String] ?? [],id:\.self){Text($0).font(.caption)}
    }.padding(14).background(Ink.sidebar,in:RoundedRectangle(cornerRadius:10))
  }
}

private struct BatteryFigurePreview: View {
  let path:String
  @State private var scale:CGFloat=1
  @Environment(\.dismiss) private var dismiss
  var body:some View{VStack{HStack{Button{scale=max(0.25,scale/1.25)}label:{Image(systemName:"minus.magnifyingglass")};Text("\(Int(scale*100))%").monospacedDigit();Button{scale=min(4,scale*1.25)}label:{Image(systemName:"plus.magnifyingglass")};Button("适合窗口"){scale=1};Spacer();Button("完成"){dismiss()}};ScrollView([.horizontal,.vertical]){if let image=NSImage(contentsOfFile:path){Image(nsImage:image).resizable().scaledToFit().frame(width:720*scale).padding()}}}.padding(20).frame(maxWidth:800,maxHeight:.infinity,alignment:.topLeading)}
}
