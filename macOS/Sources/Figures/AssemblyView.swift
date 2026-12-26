import SwiftUI
import AppKit
import UniformTypeIdentifiers

private func mm(_ d:[String:Any],_ key:String,_ fallback:Double=0)->CGFloat {CGFloat((d[key] as? NSNumber)?.doubleValue ?? fallback)}
private func sourceKey(_ p:[String:Any])->String {[p.string("figure_id"),p.string("artifact_id"),p.string("dataset_id")].joined(separator:":")}
struct AssemblySource:Identifiable {
    var id:String;var title:String;var preview:String;var panel:[String:Any]
    init(_ d:[String:Any]){id=d.string("key");title=d.string("title");preview=d.string("preview");panel=d.object("panel")}
}
struct AssemblyPanel:Identifiable {
    var id=UUID();var source:AssemblySource;var frame:CGRect;var label:String?
    var raw:[String:Any] {var p=source.panel;if let label{p["label"]=label};return p}
}
struct AssemblyDocument {
    var panels:[AssemblyPanel]=[];var sources:[AssemblySource];var layout:[String:Any];var title:String;var figureID:String;var baseArtifactID:String;var dirty=false
    var width:CGFloat {mm(layout,"width_mm",180)};var height:CGFloat {mm(layout,"height_mm",145)}
    var labels:Bool {layout["labels"] as? Bool ?? true};var labelHeight:CGFloat {labels ? mm(layout,"label_pt",10)*25.4/72+1:0}
    mutating func containPanels(){let edge=panels.reduce(CGRect.zero){$0.union($1.frame)};layout["width_mm"]=min(400,max(width,edge.maxX+4));layout["height_mm"]=min(500,max(height,edge.maxY+4))}
    var raw:[String:Any] {var l=layout;l["frames"]=panels.map{["x_mm":$0.frame.minX,"y_mm":$0.frame.minY,"width_mm":$0.frame.width,"height_mm":$0.frame.height]};var d:[String:Any]=["composition":["panels":panels.map{$0.raw},"layout":l],"figure_title":title];if figureID.isEmpty{d["figure_action"]="new"}else{d["figure_id"]=figureID};return d}
    init(_ response:[String:Any]){
        sources=response.objects("items").map(AssemblySource.init);let draft=response.object("draft"),spec=draft.object("composition");layout=spec.object("layout");title=draft.string("figure_title","科研组图");figureID=draft.string("figure_id");baseArtifactID=response.string("baseArtifactId")
        let rawPanels=spec.objects("panels"),frames=layout.objects("frames");let cols=max(1,layout.int("columns")),rows=max(1,Int(ceil(Double(rawPanels.count)/Double(cols)))),gap=mm(layout,"gap_mm",3),margin=mm(layout,"margin_mm",4),w=mm(layout,"width_mm",180),h=mm(layout,"height_mm",145),cw=(w-2*margin-CGFloat(cols-1)*gap)/CGFloat(cols),ch=(h-2*margin-CGFloat(rows-1)*gap)/CGFloat(rows)
        panels=rawPanels.enumerated().compactMap{i,p in guard let source=sources.first(where:{$0.id==sourceKey(p)}) else{return nil};let f=i<frames.count ? frames[i]:[:];return AssemblyPanel(source:source,frame:f.isEmpty ? CGRect(x:margin+CGFloat(i%cols)*(cw+gap),y:margin+CGFloat(i/cols)*(ch+gap),width:cw,height:ch):CGRect(x:mm(f,"x_mm"),y:mm(f,"y_mm"),width:mm(f,"width_mm"),height:mm(f,"height_mm")),label:p["label"] as? String)}
    }
}
@MainActor extension WorkspaceModel {
    var assembly:AssemblyDocument? {assemblyDocuments[selectedID]}
    func openAssembly(){
        focusMode="chart"
        if assembly != nil {panel="组图";navigate(refresh:false){self.apply(try await self.call("focusMode",["id":self.selectedID,"mode":"chart"]))};return}
        perform {if self.selectedID.isEmpty{self.apply(try await self.call("createSession"))};self.apply(try await self.call("focusMode",["id":self.selectedID,"mode":"chart"]));let value=try await self.call("compositionEditor",["id":self.selectedID]);self.assemblyDocuments[self.selectedID]=AssemblyDocument(value);self.panel="组图"}
    }
    func rememberAssembly(){if let d=assembly{var history=assemblyUndo[selectedID] ?? [];history.append(d);if history.count>20{history.removeFirst()};assemblyUndo[selectedID]=history}}
    func undoAssembly(){if let d=assemblyUndo[selectedID]?.popLast(){changeAssembly(d)}}
    func changeAssembly(_ document:AssemblyDocument){var d=document;d.dirty=true;assemblyDocuments[selectedID]=d}
    func saveAssembly(close:Bool=false){guard let document=assembly else{return};perform{
        let id=self.selectedID;self.apply(try await self.call("saveComposition",["id":id,"draft":document.raw,"baseArtifactId":document.baseArtifactID]));self.assemblyDocuments[id]=AssemblyDocument(try await self.call("compositionEditor",["id":id]));self.assemblyUndo[id]=[];self.panel=close ? "图表":"组图"
    }}
    func closeAssembly(){guard let document=assembly,document.dirty else{panel="图表";assemblyDocuments.removeValue(forKey:selectedID);return}
        let alert=NSAlert();alert.messageText=L("保存当前组图排版？");alert.addButton(withTitle:L("应用组图"));alert.addButton(withTitle:L("继续编辑"));alert.addButton(withTitle:L("放弃修改"));switch alert.runModal(){case .alertFirstButtonReturn:saveAssembly(close:true);case .alertThirdButtonReturn:assemblyDocuments.removeValue(forKey:selectedID);panel="图表";default:break}
    }
    func polishAssembly(text:String="按当前布局整理对齐、间距与面板标签，保留相对位置和大小。",fromComposer:Bool=false){
        guard let document=assembly else{return};guard hasKey else{credentialProvider=providerID;showingSettings=true;return}
        rememberAssembly()
        perform{let id=self.selectedID;let result=try await self.call("polishComposition",["id":id,"draft":document.raw,"baseArtifactId":document.baseArtifactID,"text":text]);self.apply(result.object("session"));var refreshed=AssemblyDocument(["items":document.sources.map{["key":$0.id,"title":$0.title,"preview":$0.preview,"panel":$0.panel]},"draft":result.object("draft"),"baseArtifactId":document.baseArtifactID]);refreshed.dirty=true;self.assemblyDocuments[id]=refreshed;self.panel="组图";if fromComposer{self.draft=""}}
    }
}

struct AssemblyView:View {
    @EnvironmentObject var m:WorkspaceModel
    @State private var selected:UUID?
    @State private var snap=true
    @State private var panTool=false
    @State private var adding=false
    @State private var command="fit"
    @State private var commandID=0
    
    var body:some View {
        if let doc=m.assembly {
            VStack(spacing:6){
                ScrollView(.horizontal,showsIndicators:false){HStack(spacing:8){
                    Button{adding.toggle()}label:{Label(L("添加面板"),systemImage:"plus.rectangle")}.buttonStyle(StudioButton()).workspacePage(isPresented:$adding){
                        ScrollView{LazyVGrid(columns:[GridItem(.adaptive(minimum:112))],spacing:10){ForEach(doc.sources){source in
                            Button{add(source.id);adding=false}label:{VStack(spacing:6){LocalImage(path:source.preview,maxPixels:240).frame(width:100,height:66).background(.white,in:RoundedRectangle(cornerRadius:5));Text(source.title).font(.custom("Arial",size:10)).lineLimit(1).frame(width:100)}.padding(6)}.buttonStyle(.plain).help(source.title).onDrag{NSItemProvider(object:source.id as NSString)}
                        }}}.padding(18)
                    }
                    SmallButton(icon:"arrow.uturn.backward",title:"撤销排版"){m.undoAssembly()}.disabled(m.assemblyUndo[m.selectedID]?.isEmpty ?? true)
                    Menu{ForEach(1...4,id:\.self){n in Button("\(n) "+L("列")){grid(n)}};Divider();Button(L("组图名称")){renameDocument()};Toggle(L("智能吸附"),isOn:$snap);Divider();ForEach([180,240,320],id:\.self){w in Button("\(w) × \(Int(Double(w)*0.75)) mm"){resizePage(CGFloat(w),CGFloat(w)*0.75)}}}label:{Label(L("排列"),systemImage:"square.grid.2x2")}.menuStyle(.borderlessButton).fixedSize()
                    SmallButton(icon:snap ? "square.grid.3x3.fill":"square.grid.3x3",title:"智能吸附"){snap.toggle()}.help(L("网格、边缘、中心与等间距吸附；Option 临时关闭"))
                    SmallButton(icon:"trash",title:"移除面板"){removeSelected()}.disabled(selected==nil)
                    Divider().frame(height:16)
                    Button{m.polishAssembly(text:L("按当前布局整理对齐、间距与面板标签，保留相对位置和大小。"))}label:{Label(L("AI 整理"),systemImage:"sparkles")}.buttonStyle(StudioButton()).disabled(doc.panels.count<2 || m.busy)
                    Button(L("应用组图")){m.saveAssembly()}.buttonStyle(StudioButton(primary:true)).disabled(doc.panels.count<2 || m.busy)
                    SmallButton(icon:m.assemblyFocus ? "arrow.down.right.and.arrow.up.left":"arrow.up.left.and.arrow.down.right",title:m.assemblyFocus ? "退出专注":"专注画布"){m.assemblyFocus.toggle()}
                    SmallButton(icon:"xmark",title:"完成排版"){m.closeAssembly()}
                }.font(.custom("Arial",size:11)).padding(.horizontal,4)}.frame(height:34)
                AssemblyCanvas(document:doc,selected:selected,snap:snap,panTool:panTool,command:command,commandID:commandID,onSelect:{selected=$0},onCommit:{id,frame in
                    guard var d=m.assembly,let i=d.panels.firstIndex(where:{$0.id==id}) else{return};m.rememberAssembly();d.panels[i].frame=frame;d.containPanels();m.changeAssembly(d)
                },onResize:{frames in
                    guard var d=m.assembly else{return};m.rememberAssembly();for i in d.panels.indices{if let f=frames[d.panels[i].id]{d.panels[i].frame=f}};d.containPanels();m.changeAssembly(d)
                },onDrop:{key,point in add(key,point:point)})
                    .clipShape(RoundedRectangle(cornerRadius:10)).overlay(RoundedRectangle(cornerRadius:10).stroke(Ink.line,lineWidth:0.5))
                    .overlay(alignment:.bottomTrailing){HStack(spacing:8){SmallButton(icon:"hand.draw",title:"平移画布",selected:panTool){panTool.toggle()};Divider().frame(height:13);SmallButton(icon:"minus",title:"缩小图片"){run("out")};Text(L(selected==nil ? "全部图片":"所选图片")).font(.custom("Arial",size:10)).foregroundStyle(Ink.muted);SmallButton(icon:"plus",title:"放大图片"){run("in")};Divider().frame(height:13);Button(L("居中")){run("center")}.buttonStyle(.plain).font(.custom("Arial",size:10))}.padding(.horizontal,10).padding(.vertical,6).background(Ink.surface,in:Capsule()).overlay(Capsule().stroke(Ink.line,lineWidth:0.5)).padding(10)}
                    .overlay(alignment:.topLeading){if doc.panels.isEmpty {Text(L("从“添加面板”选择图表或图片")).font(.custom("Arial",size:12)).foregroundStyle(Ink.muted).padding(18)}}
                    .help(L("加减按钮或捏合调整图片大小；选中一张图只改该图，未选择时调整全部。画布保持铺满。"))
            }.padding(.horizontal,8).padding(.bottom,4).disabled(m.busy).onChange(of:m.selectedID){_,_ in selected=nil;run("center")}
        }
    }
    private func run(_ value:String){command=value;commandID+=1}
    private func renameDocument(){guard let d=m.assembly else{return};let alert=NSAlert();alert.messageText=L("组图名称");alert.addButton(withTitle:L("保存"));alert.addButton(withTitle:L("取消"));let field=NSTextField(string:d.title);field.frame=NSRect(x:0,y:0,width:260,height:26);alert.accessoryView=field;if alert.runModal() == .alertFirstButtonReturn,var next=m.assembly {next.title=String(field.stringValue.prefix(80));m.changeAssembly(next)}}
    private func resizePage(_ w:CGFloat,_ h:CGFloat){guard var d=m.assembly else{return};m.rememberAssembly();let sx=w/d.width,sy=h/d.height;for i in d.panels.indices {let f=d.panels[i].frame;d.panels[i].frame=CanvasGeometry.constrain(CGRect(x:f.minX*sx,y:f.minY*sy,width:f.width*sx,height:f.height*sy),page:CGSize(width:w,height:h),minHeight:10+d.labelHeight)};d.layout["width_mm"]=w;d.layout["height_mm"]=h;m.changeAssembly(d);run("center")}
    private func grid(_ columns:Int){guard var d=m.assembly,!d.panels.isEmpty else{return};let margin:CGFloat=4,gap:CGFloat=3,rows=Int(ceil(Double(d.panels.count)/Double(columns))),w=(d.width-margin*2-CGFloat(columns-1)*gap)/CGFloat(columns),h=(d.height-margin*2-CGFloat(rows-1)*gap)/CGFloat(rows);guard h>=10+d.labelHeight,w>=10 else{return};m.rememberAssembly();for i in d.panels.indices{d.panels[i].frame=CGRect(x:margin+CGFloat(i%columns)*(w+gap),y:margin+CGFloat(i/columns)*(h+gap),width:w,height:h)};d.layout["columns"]=columns;m.changeAssembly(d)}
    private func add(_ key:String,point:CGPoint?=nil){guard var d=m.assembly,d.panels.count<12,let s=d.sources.first(where:{$0.id==key}) else{return};m.rememberAssembly();let w=min(78,d.width-8),h=min(62,d.height-8),p=point ?? CGPoint(x:4+CGFloat(d.panels.count%3)*6,y:4+CGFloat(d.panels.count%3)*6),frame=CGRect(x:min(max(0,p.x),400-w),y:min(max(0,p.y),500-h),width:w,height:h);let panel=AssemblyPanel(source:s,frame:frame);d.panels.append(panel);d.containPanels();selected=panel.id;m.changeAssembly(d)}
    private func removeSelected(){guard var d=m.assembly,let id=selected else{return};m.rememberAssembly();d.panels.removeAll{$0.id==id};m.changeAssembly(d);selected=nil}
}
