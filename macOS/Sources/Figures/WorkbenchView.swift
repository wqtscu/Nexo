import SwiftUI
import AppKit

struct FigureSelectionBar:View {
    @EnvironmentObject var m:WorkspaceModel
    private var selection:[String:Any]{m.figureSelection}
    var body:some View {
        HStack(spacing:8){

            if !selection.isEmpty {Button{m.chooseObject(nil)}label:{HStack(spacing:5){Image(systemName:"scope");Text(selection.string("label")).lineLimit(1);Image(systemName:"xmark.circle.fill")}.padding(.horizontal,9).padding(.vertical,5).background(Ink.selected,in:Capsule())}.help(selection.objects("targets").map{$0.string("label")}.prefix(12).joined(separator:"、")+" · "+L("选中对象帮助定位；也可直接描述间距和布局。点 × 清除"))}
            if selection.string("kind")=="sketch" {
                Menu {
                    ForEach([("move_legend","图例移到这里","arrow.up.left.and.arrow.down.right"),("arrow","转成箭头","arrow.up.right"),("ellipse","转成椭圆","oval"),("freehand","保留为手绘线","pencil.tip")],id:\.0) {action in
                        Button { m.applySketch(action.0) } label: {Label(action.1,systemImage:action.2)}
                    }
                } label: {Label("应用手绘",systemImage:"wand.and.stars")}
                .menuStyle(.borderlessButton).fixedSize().help("可直接应用，也可以在聊天中描述用途与样式")
            }
            if selection.objects("scope_options").count>1 {Menu{ForEach(selection.objects("scope_options").map{Entry(raw:$0)}){option in Button{m.chooseObject(nil,scope:option.id)}label:{Label(option.raw.string("label"),systemImage:selection.string("scope_mode","local")==option.id ? "checkmark":"circle")}}}label:{HStack(spacing:3){Text("范围");Image(systemName:"chevron.down").font(.system(size:8))}}.menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize().help("局部点、局部线段，或扩大到整条曲线及同一数据源")}
            if let skill=m.plotSkills.first(where:{$0.string("id")==m.workspace.string("activeSkillId")}) {Button{m.perform{m.apply(try await m.call("activatePlotSkill",["id":m.selectedID,"skillId":NSNull()]))}}label:{Label(skill.string("name"),systemImage:"sparkles").lineLimit(1);Image(systemName:"xmark.circle")}.help("当前 Skill；点击停止复用")}
            Spacer(minLength:0)
        }.font(.custom("Arial",size:11)).buttonStyle(.plain).foregroundStyle(Ink.muted).padding(.horizontal,10)
         .frame(minHeight:28).disabled(m.busy || m.navigating)
    }
}

struct FigureActionsMenu:View {
    @EnvironmentObject var m:WorkspaceModel
    @State private var compare=false
    @State private var adjust=false
    var body:some View {Menu{
        Button(L("常用微调")){adjust=true}
        if !m.workbench.object("comparison").isEmpty {Button(L("修改对比")){compare=true};Button(L("撤销上一步修改")){m.undoEdit()}}
        Menu(L("编辑约束")){ForEach(["data","axes","style"],id:\.self){key in Button{m.lockEdit(key)}label:{Label(L(["data":"数据与方法","axes":"坐标","style":"样式"][key]!),systemImage:m.workspace.object("editLocks")[key] as? Bool == true ? "lock.fill":"lock.open")}}}
    }label:{Image(systemName:"ellipsis.circle")}.menuStyle(.borderlessButton).menuIndicator(.hidden).frame(width:22).help("图表操作").workspacePage(isPresented:$adjust){QuickAdjustView().environmentObject(m)}.workspacePage(isPresented:$compare){EditComparisonView().environmentObject(m)}}
}

struct QuickAdjustView:View {
    @EnvironmentObject var m:WorkspaceModel
    @State private var value=9.0
    @State private var key="font_pt"
    var keys:[String]{switch m.figureSelection.string("kind"){case "curve":return ["line_pt","marker_pt"];case "point":return ["marker_pt"];case "legend":return ["legend_font_pt"];case "":return ["font_pt","line_pt","marker_pt","legend_font_pt"];default:return []}}
    var body:some View {VStack(alignment:.leading,spacing:14){Text(L("常用微调")).fontWeight(.semibold);if keys.isEmpty {Text(L("这个对象请通过聊天描述修改")).foregroundStyle(Ink.muted)}else{Picker("参数",selection:$key){ForEach(keys,id:\.self){Text(["font_pt":"字体","line_pt":"线宽","marker_pt":"标记大小","legend_font_pt":"图例字体"][$0]!).tag($0)}};Slider(value:$value,in:key=="line_pt" ? 0.2...6:5...24,step:0.2);HStack{Text(String(format:"%.1f pt",value));Spacer();Button("应用"){m.quickEdit(key,value)}.disabled(m.busy)}}}.font(.custom("Arial",size:12)).padding(18).frame(width:260).onAppear{key=keys.first ?? "font_pt";reset()}.onChange(of:key){_,_ in reset()}}
    func reset(){value=(m.workspace.object("config").object("style")[key] as? NSNumber)?.doubleValue ?? (key=="line_pt" ? 1:9);value=max(key=="line_pt" ? 0.2:5,min(key=="line_pt" ? 6:24,value))}
}
struct EditComparisonView:View {
    @EnvironmentObject var m:WorkspaceModel
    @Environment(\.dismiss) var dismiss
    var info:[String:Any]{m.workbench.object("comparison")}
    let names=["axes":"坐标","curves":"曲线与点","legend":"图例","text":"文字","annotations":"标注","layout":"版式","data":"数据与方法"]
    var body:some View {VStack(alignment:.leading,spacing:14){HStack{Text(L("修改对比")).font(.title3);Spacer();Button("完成"){dismiss()}};HStack{preview("before","修改前");preview("after","修改后")}.frame(minHeight:220,maxHeight:360);Text(L("本次变化")).fontWeight(.medium);ForEach(Array(Set(info.objects("changes").map{$0.string("group")})).sorted(),id:\.self){group in HStack{Text(L(names[group] ?? group));Spacer();if group != "data" {Button(L("只撤销此项")){m.undoEdit(groups:[group]);dismiss()}}}};Button(L("撤销全部修改")){m.undoEdit();dismiss()}}.font(.custom("Arial",size:12)).padding(22).frame(minWidth:420,idealWidth:720,maxWidth:800).background(Ink.canvas)}
    func preview(_ key:String,_ title:String)->some View {VStack{Text(L(title)+" · v\(info.object(key).int("versionNumber"))").foregroundStyle(Ink.muted);LocalImage(path:info.object(key).string("preview",info.object(key).string("png")),maxPixels:900).background(.white,in:RoundedRectangle(cornerRadius:8))}.frame(maxWidth:.infinity)}
}
struct InteractiveFigure:NSViewRepresentable {
    @EnvironmentObject var m:WorkspaceModel
    func makeNSView(context:Context)->FigureHitView{FigureHitView()}
    static func dismantleNSView(_ view:FigureHitView,coordinator:()){view.image=nil;view.scene=[:];view.selection=[:];view.select=nil;view.pick=nil;view.selectRegion=nil;view.selectStroke=nil;view.selectSketch=nil;view.zoomChanged=nil;view.modeChanged=nil}
    func updateNSView(_ view:FigureHitView,context:Context){
        view.configure(path:m.artifact.string("preview",m.artifact.string("png")),scene:m.previewingFigure ? [:]:m.workbench,selection:m.readOnlyCanvas ? [:]:m.figureSelection)
        view.fullImagePath=m.artifact.string("png")
        view.applyViewport(zoom:m.figureZoom,reset:m.figureViewportReset)
        view.zoomChanged={m.figureZoom=$0}
        view.modeChanged={m.objectMode=$0};view.requestCanvasFocus(m.canvasFocusRequest)
        view.mode=m.readOnlyCanvas ? "pan":m.objectMode;view.enabled = !m.readOnlyCanvas && !m.busy && !m.navigating && m.workbench.string("artifactId")==m.artifact.string("id")
        view.select={id,roi in m.chooseObject(id,roi:roi)};view.pick={id,add in m.chooseObject(id,additive:add)};view.selectRegion={m.chooseObject(nil,region:$0)};view.selectStroke={m.chooseObject(nil,stroke:$0)};view.selectSketch={m.chooseObject(nil,sketch:$0)}
        view.toolTip="双指捏合缩放；滚动平移；⌘滚轮缩放。选择手形工具可拖动平移；+ / − 缩放，0 适合窗口。"+L("框选后描述修改；⌘ 或 Shift 点击可多选，Option 点击点可选整条线。Esc 清除。")
    }
}
private final class FigureOutline:NSView {
    var path:NSBezierPath? {didSet{needsDisplay=true}}
    var filled=false
    var fillPath:NSBezierPath?
    override var isFlipped:Bool{true}
    override func hitTest(_ point:NSPoint)->NSView?{nil}
    override func draw(_ dirtyRect:NSRect){guard let path else{return};if filled{NSColor.controlAccentColor.withAlphaComponent(0.08).setFill();path.fill()};if let fillPath{NSColor.controlAccentColor.withAlphaComponent(0.14).setFill();fillPath.fill()};NSColor.controlAccentColor.withAlphaComponent(0.85).setStroke();path.lineWidth=1;path.stroke()}
}
final class FigureHitView:NSView {
    let picture=NSImageView()
    private let outline=FigureOutline()
    private var imagePath="",sceneID=""
    var fullImagePath=""
    private(set) var zoom=1.0
    private(set) var pan=NSPoint.zero
    private var viewportReset = -1,loadedPixels=1600
    var zoomChanged:((Double)->Void)?
    private var panStart:NSPoint?,panOrigin=NSPoint.zero
    var image:NSImage? {didSet{if oldValue !== image {picture.image=image;needsLayout=true}}}
    var scene:[String:Any]=[:] {didSet{needsLayout=true}}
    var selection:[String:Any]=[:] {didSet{updateOutline()}}
    var mode="point" {didSet{if oldValue != mode{window?.invalidateCursorRects(for:self)}}}
    var enabled=true
    var modeChanged:((String)->Void)?
    private var temporaryPan=false,focusRequest=0
    func requestCanvasFocus(_ request:Int){guard request != focusRequest else{return};focusRequest=request;DispatchQueue.main.async{[weak self] in guard let self else{return};self.window?.makeFirstResponder(self)}}
    override func resetCursorRects(){addCursorRect(bounds,cursor:temporaryPan || mode=="pan" ? .openHand:mode=="point" ? .arrow:.crosshair)}
    override func resignFirstResponder()->Bool{temporaryPan=false;panStart=nil;window?.invalidateCursorRects(for:self);return super.resignFirstResponder()}
    var pick:((String?,Bool)->Void)?
    var select:((String?,[Int]?)->Void)?,selectRegion:(([Double])->Void)?,selectStroke:(([String:Any])->Void)?,selectSketch:(([String:Any])->Void)?
    private var strokePoints:[NSPoint]=[]
    var start:NSPoint?,end:NSPoint?,roiObject:[String:Any]?
    private var downEvent:NSEvent?,dragged=false
    override var isFlipped:Bool{true}
    override var acceptsFirstResponder:Bool{true}
    override init(frame:NSRect){super.init(frame:frame);wantsLayer=true;layer?.masksToBounds=true;picture.imageScaling = .scaleAxesIndependently;addSubview(picture);addSubview(outline)}
    required init?(coder:NSCoder){fatalError("init(coder:) has not been implemented")}
    override func hitTest(_ p:NSPoint)->NSView?{bounds.contains(convert(p,from:superview)) ? self:nil}
    func configure(path:String,scene next:[String:Any],selection selected:[String:Any]){
        if imagePath != path {imagePath=path;loadedPixels=1600;image=PreviewImages.load(path,pixels:1600)}
        let id=next.string("artifactId");if sceneID != id {sceneID=id;scene=next;start=nil;end=nil;roiObject=nil;strokePoints=[]}
        if !NSDictionary(dictionary:selection).isEqual(to:selected){selection=selected}
    }
    var baseFit:NSRect{let aspect=(scene["aspect"] as? NSNumber)?.doubleValue ?? (image.map{$0.size.width/$0.size.height} ?? 1.3);let w=min(max(0,bounds.width-8),max(0,bounds.height-8)*aspect),h=w/aspect;return NSRect(x:(bounds.width-w)/2,y:(bounds.height-h)/2,width:w,height:h)}
    var fit:NSRect{let base=baseFit,w=base.width*zoom,h=base.height*zoom;return NSRect(x:(bounds.width-w)/2+pan.x,y:(bounds.height-h)/2+pan.y,width:w,height:h)}
    func clampPan(){let f=baseFit;let x=max(0,(f.width*zoom-bounds.width)/2),y=max(0,(f.height*zoom-bounds.height)/2);pan.x=max(-x,min(x,pan.x));pan.y=max(-y,min(y,pan.y))}
    func applyViewport(zoom value:Double,reset:Int){if viewportReset != reset{viewportReset=reset;pan = .zero};setZoom(value,notify:false)}
    func setZoom(_ value:Double,anchor:NSPoint?=nil,notify:Bool=true){
        guard value.isFinite else{return};let old=fit,next=max(0.25,min(8,value));if let anchor,old.width>0,old.height>0{let fx=(anchor.x-old.minX)/old.width,fy=(anchor.y-old.minY)/old.height,b=baseFit;pan=NSPoint(x:anchor.x-bounds.midX-(fx-0.5)*b.width*next,y:anchor.y-bounds.midY-(fy-0.5)*b.height*next)}
        zoom=next;clampPan();let pixels=min(6000,max(1600,Int(ceil(zoom))*1600))
        if (pixels>loadedPixels || pixels<=loadedPixels/2 || (zoom<=1 && loadedPixels>1600)) && !fullImagePath.isEmpty,let resized=PreviewImages.load(fullImagePath,pixels:pixels){image=resized;loadedPixels=pixels}
        needsLayout=true;layoutSubtreeIfNeeded();if notify{zoomChanged?(zoom)}
    }
    override func magnify(with event:NSEvent){setZoom(zoom*(1+event.magnification),anchor:convert(event.locationInWindow,from:nil))}
    override func scrollWheel(with event:NSEvent){if event.modifierFlags.contains(.command)||event.modifierFlags.contains(.control){setZoom(zoom*exp(event.scrollingDeltaY*0.01),anchor:convert(event.locationInWindow,from:nil))}else if zoom>1{pan.x += event.scrollingDeltaX;pan.y += event.scrollingDeltaY;clampPan();needsLayout=true}else{super.scrollWheel(with:event)}}
    override func layout(){super.layout();clampPan();picture.frame=fit;outline.frame=bounds;updateOutline()}
    func rect(_ o:[String:Any])->NSRect{let a=o["bounds"] as? [Double] ?? [0,0,0,0],f=fit;return NSRect(x:f.minX+a[0]*f.width,y:f.minY+a[1]*f.height,width:a[2]*f.width,height:a[3]*f.height)}
    func point(_ o:[String:Any])->NSPoint{let a=o["position"] as? [Double] ?? [0,0],f=fit;return NSPoint(x:f.minX+a[0]*f.width,y:f.minY+a[1]*f.height)}
    func updateOutline(){
        let path=NSBezierPath(),fills=NSBezierPath();outline.filled=false;outline.fillPath=nil
        func mark(_ r:NSRect){let p=NSBezierPath(roundedRect:r,xRadius:2.5,yRadius:2.5);path.append(p);fills.append(p)}
        if selection.string("kind")=="sketch",let strokes=selection["strokes"] as? [[[Double]]] {let f=fit;for stroke in strokes{appendStroke(stroke.map{NSPoint(x:f.minX+$0[0]*f.width,y:f.minY+$0[1]*f.height)},to:path,closed:false)}}
        if dragged && mode != "point" {appendStroke(strokePoints,to:path,closed:strokeClosed);outline.filled=strokeClosed}
        else if dragged,let a=start,let b=end {path.appendRect(NSRect(x:min(a.x,b.x),y:min(a.y,b.y),width:abs(a.x-b.x),height:abs(a.y-b.y)));outline.filled=true}
        else if selection.string("kind") != "sketch" {
            let objects=selection.string("kind")=="multi" ? selection.objects("targets"):selection.string("kind")=="region" ? selection.objects("targets").filter{!["curve","axes"].contains($0.string("kind"))}:[selection]
            for o in objects {
                switch o.string("kind") {
                case "point":let p=point(o);mark(NSRect(x:p.x-4.5,y:p.y-4.5,width:9,height:9))
                case "points":let indices=Set(o["point_indices"] as? [Int] ?? []);for p in scene.objects("objects") where p.string("series")==o.string("series") && p.string("kind")=="point" && (o["all"] as? Bool == true || indices.contains(p.int("index"))){let q=point(p);mark(NSRect(x:q.x-4.5,y:q.y-4.5,width:9,height:9))}
                case "segments":let chosen=Set(o["segment_indices"] as? [Int] ?? []),points=scene.objects("objects").filter{$0.string("kind")=="point" && $0.string("series")==o.string("series")}.sorted{$0.int("index")<$1.int("index")};for (i,p) in points.enumerated() where i>0 && chosen.contains(points[i-1].int("index")) && p.int("index")==points[i-1].int("index")+1 {path.move(to:point(points[i-1]));path.line(to:point(p))}
                case "curve":let points=scene.objects("objects").filter{$0.string("kind")=="point" && $0.string("series")==o.string("series")}.sorted{$0.int("index")<$1.int("index")};for (i,p) in points.enumerated(){let q=point(p);if o["connected"] as? Bool == true{if i==0 || p.int("index") != points[i-1].int("index")+1{path.move(to:q)}else{path.line(to:q)}}else{mark(NSRect(x:q.x-4.5,y:q.y-4.5,width:9,height:9))}}
                default:if o["connected"] as? Bool == true,let pts=o["vertices"] as? [[Double]],!pts.isEmpty {let f=fit;appendStroke(pts.map{NSPoint(x:f.minX+$0[0]*f.width,y:f.minY+$0[1]*f.height)},to:path,closed:false)}else if o["bounds"] != nil {mark(rect(o).insetBy(dx:-2,dy:-2))}
                }
            }
        }
        outline.fillPath=fills.isEmpty ? nil:fills;outline.path=path.isEmpty ? nil:path
    }
    func commit(_ id:String?,event:NSEvent){
        let add=event.modifierFlags.contains(.command) || event.modifierFlags.contains(.shift)
        if let object=scene.objects("objects").first(where:{$0.string("id")==id}) {
            if add && !selection.isEmpty {let old=selection.string("kind")=="multi" ? selection.objects("targets"):[selection];let targets=old.contains{$0.string("id")==id} ? old.filter{$0.string("id") != id}:old+[object];selection=targets.isEmpty ? [:]:["id":"multi","kind":"multi","targets":targets]}
            else {selection=object}
        }else{selection=[:]}
        if let pick {pick(id,add)}else{select?(id,nil)}
    }

    override func mouseDown(with event:NSEvent){let p=convert(event.locationInWindow,from:nil);window?.makeFirstResponder(self);if mode=="pan" || temporaryPan{panStart=p;panOrigin=pan;NSCursor.closedHand.set();return};guard enabled,fit.contains(p) else{return};start=p;end=p;strokePoints=[p];downEvent=event;dragged=false;roiObject=mode != "point" ? nil:scene.objects("objects").first{$0.string("kind")=="image" && rect($0).contains(p)}}
    func componentHit(_ o:[String:Any],_ p:NSPoint)->Bool {
        guard let raw=o["vertices"] as? [[Double]],!raw.isEmpty else{return rect(o).insetBy(dx:-3,dy:-3).contains(p)}
        let f=fit,pts=raw.map{NSPoint(x:f.minX+$0[0]*f.width,y:f.minY+$0[1]*f.height)}
        if o["connected"] as? Bool != true {return pts.contains{hypot($0.x-p.x,$0.y-p.y)<7}}
        for i in 1..<max(1,pts.count){let a=pts[i-1],b=pts[i],dx=b.x-a.x,dy=b.y-a.y,l=dx*dx+dy*dy;let t=l>0 ? max(0,min(1,((p.x-a.x)*dx+(p.y-a.y)*dy)/l)):0;if hypot(p.x-a.x-t*dx,p.y-a.y-t*dy)<5{return true}};return false
    }
    func clickTarget(_ event:NSEvent){let p=convert(event.locationInWindow,from:nil),objects=scene.objects("objects")
        // Labels and leaves outrank a container (e.g. one legend label vs whole legend).
        if let label=objects.filter({["component","xlabel","ylabel","y2label","title","annotation"].contains($0.string("kind")) && componentHit($0,p)}).sorted(by:{rect($0).width*rect($0).height<rect($1).width*rect($1).height}).first{commit(label.string("id"),event:event);return}
        let nearest=objects.filter{$0.string("kind")=="point"}.min{hypot(point($0).x-p.x,point($0).y-p.y)<hypot(point($1).x-p.x,point($1).y-p.y)}
        if let o=nearest,hypot(point(o).x-p.x,point(o).y-p.y)<8 {commit(mode=="curve" || event.modifierFlags.contains(.option) || event.clickCount>1 ? "curve:"+o.string("series"):o.string("id"),event:event)}
        else if let curve=curveAt(p,objects){commit(curve,event:event)}
        else if let legend=objects.first(where:{$0.string("kind")=="legend" && rect($0).contains(p)}){commit(legend.string("id"),event:event)}
        else if let axes=objects.first(where:{$0.string("kind")=="axes" && rect($0).insetBy(dx:-5,dy:-5).contains(p) && !rect($0).insetBy(dx:5,dy:5).contains(p)}){commit(axes.string("id"),event:event)}else{commit(nil,event:event)}
    }

    func curveAt(_ p:NSPoint,_ objects:[[String:Any]])->String? {
        let connected=Set(objects.filter{$0.string("kind")=="curve" && $0["connected"] as? Bool == true}.map{$0.string("series")})
        let groups=Dictionary(grouping:objects.filter{$0.string("kind")=="point" && connected.contains($0.string("series"))},by:{$0.string("series")});var best=6.0;var found:String?
        for (series,items) in groups {let ordered=items.sorted{$0.int("index")<$1.int("index")};for i in 1..<max(1,ordered.count){guard ordered[i].int("index")==ordered[i-1].int("index")+1 else{continue};let a=point(ordered[i-1]),b=point(ordered[i]);let dx=b.x-a.x,dy=b.y-a.y,len=dx*dx+dy*dy;guard len>0 else{continue};let t=max(0,min(1,((p.x-a.x)*dx+(p.y-a.y)*dy)/len));let d=hypot(p.x-a.x-t*dx,p.y-a.y-t*dy);if d<best{best=d;found="curve:"+series}}};return found
    }
    override func menu(for event:NSEvent)->NSMenu? {
        guard enabled else{return nil};let p=convert(event.locationInWindow,from:nil),objects=scene.objects("objects"),menu=NSMenu()
        if let o=objects.filter({$0.string("kind")=="point"}).min(by:{hypot(point($0).x-p.x,point($0).y-p.y)<hypot(point($1).x-p.x,point($1).y-p.y)}),hypot(point(o).x-p.x,point(o).y-p.y)<14 {
            for (title,id) in [("选择这个数据点",o.string("id")),("选择整条曲线","curve:"+o.string("series"))] {let item=NSMenuItem(title:title,action:#selector(selectMenu(_:)),keyEquivalent:"");item.target=self;item.representedObject=id;menu.addItem(item)}
        };let clear=NSMenuItem(title:L("清除选择"),action:#selector(selectMenu(_:)),keyEquivalent:"");clear.target=self;menu.addItem(clear);return menu
    }
    @objc func selectMenu(_ item:NSMenuItem){select?(item.representedObject as? String,nil)}
    override func keyDown(with event:NSEvent){
        let key=(event.charactersIgnoringModifiers ?? "").lowercased()
        if key==" " && !event.modifierFlags.contains(.command){temporaryPan=true;window?.invalidateCursorRects(for:self);return}
        if !event.modifierFlags.intersection([.command,.control,.option]).isEmpty{super.keyDown(with:event);return}
        if enabled,let next=["v":"point","h":"pan","l":"freehand","b":"brush","p":"sketch"][key]{mode=next;modeChanged?(next);return}
        if key=="+" || key=="="{setZoom(zoom*1.25)}else if key=="-"{setZoom(zoom/1.25)}else if key=="0"{pan = .zero;setZoom(1)}
        else if event.keyCode==53 {start=nil;end=nil;strokePoints=[];dragged=false;roiObject=nil;downEvent=nil;panStart=nil;temporaryPan=false;select?(nil,nil);updateOutline();window?.invalidateCursorRects(for:self)}
        else{super.keyDown(with:event)}
    }
    override func keyUp(with event:NSEvent){if event.charactersIgnoringModifiers==" "{temporaryPan=false;window?.invalidateCursorRects(for:self)}else{super.keyUp(with:event)}}

    func appendStroke(_ pts:[NSPoint],to path:NSBezierPath,closed:Bool){guard let first=pts.first else{return};path.move(to:first);for p in pts.dropFirst(){path.line(to:p)};if closed{path.close()}}
    var strokeClosed:Bool {mode=="freehand" && strokePoints.count>=3}
    func appendStrokePoint(_ p:NSPoint){if let last=strokePoints.last,hypot(last.x-p.x,last.y-p.y)<1.5{return};strokePoints.append(p);if strokePoints.count>512{strokePoints=strokePoints.enumerated().filter{$0.offset%2==0 || $0.offset==512}.map{$0.element}}}
    override func mouseDragged(with event:NSEvent){if let a=panStart{let p=convert(event.locationInWindow,from:nil);pan=NSPoint(x:panOrigin.x+p.x-a.x,y:panOrigin.y+p.y-a.y);clampPan();needsLayout=true;return};guard let a=start else{return};let p=convert(event.locationInWindow,from:nil),r=roiObject.map{rect($0)} ?? fit;end=NSPoint(x:max(r.minX,min(r.maxX,p.x)),y:max(r.minY,min(r.maxY,p.y)));if mode != "point",let end{appendStrokePoint(end)};if hypot(p.x-a.x,p.y-a.y)>4{dragged=true};updateOutline()}
    override func mouseUp(with event:NSEvent){if panStart != nil{panStart=nil;window?.invalidateCursorRects(for:self);return};defer{start=nil;end=nil;strokePoints=[];roiObject=nil;downEvent=nil;dragged=false;updateOutline()};guard enabled,let a=start,let b=end else{return}
        if !dragged {if let downEvent {clickTarget(downEvent)};return}
        if mode != "point" {let f=fit;guard f.width>0,f.height>0,strokePoints.count>=2 else{return};let stroke:[String:Any]=["points":strokePoints.map{[max(0,min(1,Double(($0.x-f.minX)/f.width))),max(0,min(1,Double(($0.y-f.minY)/f.height)))]},"closed":strokeClosed,"tolerance":[min(0.05,7/f.width),min(0.05,7/f.height)]];if mode=="sketch" {var strokes=selection.string("kind")=="sketch" ? (selection["strokes"] as? [[[Double]]] ?? []):[];strokes.append(stroke["points"] as? [[Double]] ?? []);selection=["kind":"sketch","strokes":strokes];selectSketch?(stroke)}else{selection=["id":"region","kind":"region","stroke":stroke];selectStroke?(stroke)};return}
        guard abs(a.x-b.x)>3,abs(a.y-b.y)>3 else{return}
        if let o=roiObject,let x=o["xlim"] as? [Double],let y=o["ylim"] as? [Double] {let r=rect(o);func px(_ p:NSPoint)->(Double,Double){(x[0]+(p.x-r.minX)/r.width*(x[1]-x[0]),y[1]+(p.y-r.minY)/r.height*(y[0]-y[1]))};let u=px(a),v=px(b);select?(o.string("id"),[max(0,Int(floor(min(u.0,v.0)))),max(0,Int(floor(min(u.1,v.1)))),Int(ceil(max(u.0,v.0))),Int(ceil(max(u.1,v.1)))])}
        else {let f=fit;guard f.width>0,f.height>0 else{return};let r=[(min(a.x,b.x)-f.minX)/f.width,(min(a.y,b.y)-f.minY)/f.height,abs(a.x-b.x)/f.width,abs(a.y-b.y)/f.height].map{Double($0)};selection=["id":"region","kind":"region","bounds":r];selectRegion?(r)}
    }
}
