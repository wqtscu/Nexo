import SwiftUI
import AppKit
import UniformTypeIdentifiers

struct ReferenceStyleView:View {
    @EnvironmentObject var m:WorkspaceModel
    @Environment(\.dismiss) private var dismiss
    @State private var reference:[String:Any]=[:]
    @State private var draft:[String:Any]=[:]
    @State private var savedReferences:[[String:Any]]=[]
    @State private var source=""
    @State private var model=""
    @State private var name=""
    @State private var working=false
    @State private var stage=""
    @State private var issue=""
    @State private var saved=false
    @State private var library:[[String:Any]]=[]
    @State private var kinds:[[String:Any]]=[]
    @State private var chartKind="nyquist"
    @State private var customKind=""
    private var visionModels:[Entry] { m.configuredVisionModels }
    private var previewPath:String {draft.object("preview").string("png")}
    var body:some View {
        VStack(alignment:.leading,spacing:16){
            HStack{VStack(alignment:.leading,spacing:5){Text("风格参考库").font(.system(size:20,weight:.semibold));Text("每种图一个参考，之后自动复用。更换参考只影响这一图型。").foregroundStyle(Ink.muted)};Spacer();Button("完成"){dismiss()}.disabled(working)}
            HStack{Picker("图型",selection:$chartKind){ForEach(kinds.map{Entry(raw:$0.merging(["id":$0.string("kind")]){_,new in new})}){item in Text(item.raw.string("label")).tag(item.id)};Text("新图型…").tag("custom")}.frame(width:250);if chartKind=="custom"{TextField("例如：腐蚀速率对比图",text:$customKind).textFieldStyle(.roundedBorder)};Spacer()}.disabled(working)
            if !library.isEmpty {ScrollView{VStack(spacing:3){ForEach(library.map{Entry(raw:$0.merging(["id":$0.string("kind")]){_,new in new})}){item in Button{loadLibrary(item.id)}label:{HStack{LocalImage(path:item.raw.object("reference").string("preview"),maxPixels:100).frame(width:38,height:32);Text(item.raw.string("label")).fontWeight(.medium);Text(item.raw.string("name")).foregroundStyle(Ink.muted).lineLimit(1);Spacer();if chartKind==item.id{Image(systemName:"checkmark")}}.padding(5).contentShape(Rectangle())}.buttonStyle(.plain).disabled(working)}}}.frame(maxHeight:90)}
            HStack(alignment:.top,spacing:14){
                imageCard(title:"参考图片",path:reference.string("preview"),empty:"选择一张论文图或截图")
                imageCard(title:previewPath.isEmpty ? "当前图表":"应用后预览",path:previewPath.isEmpty ? m.artifact.string("preview",m.artifact.string("png")):previewPath,empty:"先提取风格，绘图时也能复用")
            }.frame(height:205)
            HStack(spacing:10){
                Button{chooseImage()}label:{Label(reference.isEmpty ? "选择图片…":"更换图片…",systemImage:"photo.badge.plus")}.buttonStyle(StudioButton()).disabled(working)
                Button("粘贴图片"){pasteImage()}.buttonStyle(StudioButton()).disabled(working)
                if !savedReferences.isEmpty {Menu("已导入"){ForEach(savedReferences.map{Entry(raw:$0.merging(["id":$0.string("referenceId")]){_,new in new})}){entry in Button(entry.raw.string("name")){select(entry.raw)}}}.fixedSize().disabled(working)}
                Spacer()
                Picker("分析模型",selection:$model){ForEach(visionModels){entry in Text(entry.title).tag(entry.id)}}.labelsHidden().frame(maxWidth:195).disabled(working)
            }
            TextField("来源（可选）：论文标题、DOI 或图号",text:$source).textFieldStyle(.roundedBorder).disabled(working)
            if draft.isEmpty {
                Text("所选图片会发送给上方模型提取配色、字体、线条和坐标轴外观；数据与绘图计算留在本机。不会从参考图复制数值、单位或实验结论。")
                    .font(.system(size:12)).foregroundStyle(Ink.muted).fixedSize(horizontal:false,vertical:true)
                if visionModels.isEmpty{Text("请先在设置中配置支持图片的模型。").font(.caption).foregroundStyle(Ink.muted)}
            } else {
                HStack(spacing:10){TextField("风格名称",text:$name).textFieldStyle(.plain).font(.system(size:14,weight:.semibold));Spacer();ForEach(Array((draft.object("styleDefaults")["palette_colors"] as? [String] ?? []).enumerated()),id:\.offset){_,hex in RoundedRectangle(cornerRadius:4).fill(swatch(hex)).frame(width:20,height:20).overlay(RoundedRectangle(cornerRadius:4).stroke(Ink.line)).help(hex)}}
                ScrollView{VStack(alignment:.leading,spacing:7){Text(draft.string("description")).font(.system(size:12));if !draft.object("preview").string("scope").isEmpty{Text(draft.object("preview").string("scope")).font(.system(size:11,weight:.medium))};ForEach(Array(Set((draft["caveats"] as? [String] ?? []) + (draft.object("preview")["warnings"] as? [String] ?? []))).sorted(),id:\.self){Text($0).font(.system(size:11)).foregroundStyle(Ink.muted)}}.frame(maxWidth:.infinity,alignment:.leading)}.frame(maxHeight:100)
            }
            if !issue.isEmpty {Text(issue).font(.system(size:12)).foregroundStyle(.red).textSelection(.enabled).fixedSize(horizontal:false,vertical:true)}
            Spacer(minLength:0)
            HStack(spacing:10){
                if working{ProgressView().controlSize(.small);Text(stage).font(.caption).foregroundStyle(Ink.muted);Spacer();Button("停止"){Task{_ = try? await m.call("cancelChat",["id":m.selectedID])}}}
                else {
                    Button(draft.isEmpty ? "提取并预览":"重新提取"){analyze()}.buttonStyle(StudioButton(primary:draft.isEmpty)).disabled(reference.isEmpty || model.isEmpty || visionModels.isEmpty)
                    Spacer()
                    if !draft.isEmpty {
                        Button(saved ? "已保存":"设为此图型参考"){save()}.buttonStyle(StudioButton()).disabled(saved || m.agentPermission=="read_only" || chartKind=="custom" && customKind.trimmingCharacters(in:.whitespaces).isEmpty)
                        if !m.artifact.isEmpty {Button("应用到当前图"){apply()}.buttonStyle(StudioButton(primary:true)).disabled(previewPath.isEmpty || m.agentPermission=="read_only")}
                    }
                }
            }
        }.padding(22).frame(maxWidth:720,maxHeight:.infinity,alignment:.topLeading).background(Ink.surface).foregroundStyle(Ink.text).font(.system(size:12))
        .interactiveDismissDisabled(working)
        .onChange(of:model){_,_ in if !working {draft=[:];saved=false;issue=""}}
        .onChange(of:source){_,_ in if !working {draft=[:];saved=false;issue=""}}
        .task{model=visionModels.contains(where:{$0.id==m.model}) ? m.model:visionModels.first?.id ?? "";chartKind=m.artifact.object("project").string("chartKind",m.workspace.object("config").string("plot_type","nyquist"));if chartKind=="custom"{chartKind="nyquist"};await load();await loadCatalog()}
    }
    private func imageCard(title:String,path:String,empty:String)->some View {
        VStack(alignment:.leading,spacing:8){Text(title).font(.system(size:11,weight:.medium)).foregroundStyle(Ink.muted);ZStack{RoundedRectangle(cornerRadius:10).fill(Ink.canvas);if !path.isEmpty{LocalImage(path:path,maxPixels:1000).padding(8)}else{VStack(spacing:10){Image(systemName:"photo").font(.system(size:26,weight:.light));Text(empty).font(.system(size:12)).multilineTextAlignment(.center)}.foregroundStyle(Ink.muted).padding(12)}}.overlay(RoundedRectangle(cornerRadius:10).stroke(Ink.line))}.frame(maxWidth:.infinity)
    }
    private func swatch(_ hex:String)->Color {let value=UInt32(hex.dropFirst(),radix:16) ?? 0;return Color(red:Double((value>>16)&255)/255,green:Double((value>>8)&255)/255,blue:Double(value&255)/255)}
    private func select(_ value:[String:Any]){reference=value;source=value.string("source");draft=[:];name="";saved=false;issue=""}
    private func load()async {do{let state=try await m.call("referenceStyleState",["id":m.selectedID]);savedReferences=state.objects("references");if reference.isEmpty,let last=savedReferences.last{select(last)}}catch{issue=error.localizedDescription}}
    private func chooseImage(){let panel=NSOpenPanel();panel.allowedContentTypes=[.png,.jpeg];panel.allowsMultipleSelection=false;panel.canChooseDirectories=false;panel.prompt="作为风格参考";guard panel.runModal() == .OK,let url=panel.url else{return};run("正在导入参考图…"){let value=try await m.call("importReferenceStyleImage",["id":m.selectedID,"path":url.path,"source":source]);select(value);await load()}}
    private func analyze(){run("正在识别论文图的外观…"){draft=[:];saved=false;let value=try await m.call("analyzeReferenceStyle",["id":m.selectedID,"referenceId":reference.string("referenceId"),"model":model,"source":source]);draft=value;name=value.string("name");if !m.artifact.isEmpty{stage="正在用当前数据生成预览…";draft=try await m.call("previewReferenceStyle",["id":m.selectedID,"draftId":value.string("draftId")])}}}
    private func save(){run("正在保存风格参考…"){let result=try await m.call("saveStyleReference",["id":m.selectedID,"draftId":draft.string("draftId"),"chartKind":chartKind=="custom" ? customKind:chartKind]);m.apply(result.object("session"));saved=true;await loadCatalog();try await m.refreshReferences()}}
    private func loadCatalog()async{do{let value=try await m.call("styleReferenceLibrary");library=value.objects("items");kinds=value.objects("kinds");for item in library where !kinds.contains(where:{$0.string("kind")==item.string("kind")}){kinds.append(["kind":item.string("kind"),"label":item.string("label")])}}catch{issue=error.localizedDescription}}
    private func loadLibrary(_ kind:String){run("正在打开参考…"){chartKind=kind;select(try await m.call("loadStyleReference",["id":m.selectedID,"kind":kind]));await load()}}
    private func pasteImage(){guard let data=ImageClipboard.png() else{issue="剪贴板里没有图片";return};run("正在粘贴图片…"){select(try await m.call("importChatImage",["id":m.selectedID,"base64":data.base64EncodedString()]));await load()}}
    private func apply(){run("正在应用风格…"){m.apply(try await m.call("applyReferenceStyle",["id":m.selectedID,"draftId":draft.string("draftId")]));try await m.refreshReferences();m.panel="图表";m.focusMode="chart";m.apply(try await m.call("focusMode",["id":m.selectedID,"mode":"chart"]));dismiss()}}
    private func run(_ label:String,_ action:@escaping () async throws->Void){working=true;stage=label;issue="";Task{defer{working=false;stage=""};do{try await action()}catch{issue=error.localizedDescription}}}
}
