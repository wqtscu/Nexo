import AppKit
import SwiftUI
import OSLog
let startupLog=Logger(subsystem:"studio.nexo.tests.zoom",category:"Startup")
@main struct FigureZoomTests {
 @MainActor static func main() throws {
  _ = NSApplication.shared;NSApp.setActivationPolicy(.prohibited)
  let root=URL(fileURLWithPath:FileManager.default.currentDirectoryPath),version=(try JSONSerialization.jsonObject(with:Data(contentsOf:root.appendingPathComponent("package.json"))) as! [String:Any]).string("version")
  let fixture=try JSONSerialization.jsonObject(with:Data(contentsOf:root.appendingPathComponent("outputs/v\(version)/workbench-fixture.json"))) as! [String:Any]
  let session=fixture.object("session"),scene=fixture.object("workbench"),artifact=session.object("artifact"),source=artifact.string("png"),before=try Data(contentsOf:URL(fileURLWithPath:source))
  var checks:[String]=[];func check(_ condition:Bool,_ name:String){precondition(condition,name);checks.append(name)}
  let largePath=root.appendingPathComponent("outputs/v\(version)/memory-image.png")
  do {
   let bitmap=NSBitmapImageRep(bitmapDataPlanes:nil,pixelsWide:3200,pixelsHigh:2400,bitsPerSample:8,samplesPerPixel:4,hasAlpha:true,isPlanar:false,colorSpaceName:.deviceRGB,bytesPerRow:0,bitsPerPixel:0)!
   try bitmap.representation(using:.png,properties:[:])!.write(to:largePath)
  }
  do {
   let canvas=FigureHitView(frame:NSRect(x:0,y:0,width:900,height:700));canvas.configure(path:largePath.path,scene:[:],selection:[:]);canvas.fullImagePath=largePath.path
   canvas.setZoom(4);check(canvas.image!.size.width==3200,"zoom decodes enough pixels for detail")
   canvas.setZoom(1);check(canvas.image!.size.width<=1600,"zooming out releases the full resolution bitmap")
   let one=PreviewImages.load(largePath.path,pixels:3200),two=PreviewImages.load(largePath.path,pixels:3200)
   check(one !== two,"large zoom bitmaps are not retained by shared cache")
   let small=PreviewImages.load(largePath.path,pixels:400);check(small === PreviewImages.load(largePath.path,pixels:400),"small thumbnails reuse bounded cache")
   PreviewImages.purge();check(small !== PreviewImages.load(largePath.path,pixels:400),"memory pressure can release thumbnail cache")
  }
  try FileManager.default.removeItem(at:largePath)
  func settle(_ host:NSView){for _ in 0..<5{RunLoop.current.run(until:Date(timeIntervalSinceNow:0.02));host.layoutSubtreeIfNeeded()}}
  func find(_ v:NSView)->FigureHitView?{if let canvas=v as? FigureHitView{return canvas};for child in v.subviews{if let canvas=find(child){return canvas}};return nil}
  for (w,h) in [(1320.0,850.0),(560.0,540.0)]{
   let model=WorkspaceModel();model.apply(session);model.workbench=scene;model.focusMode="chart";model.objectMode="pan"
   let host=NSHostingView(rootView:WorkspaceView(connectsToCore:false).environmentObject(model).frame(width:w,height:h)),window=NSWindow(contentRect:NSRect(x:0,y:0,width:w,height:h),styleMask:.borderless,backing:.buffered,defer:false);window.isReleasedWhenClosed=false;window.contentView=host;settle(host)
   let canvas=find(host)!;canvas.fullImagePath=source;let original=canvas.fit;var edits=0;canvas.pick={_,_ in edits += 1};canvas.selectRegion={_ in edits += 1}
   func key(_ type:NSEvent.EventType,_ value:String)->NSEvent{NSEvent.keyEvent(with:type,location:.zero,modifierFlags:[],timestamp:0,windowNumber:window.windowNumber,context:nil,characters:value,charactersIgnoringModifiers:value,isARepeat:false,keyCode:value==" " ? 49:0)!}
   canvas.keyDown(with:key(.keyDown,"l"));settle(host);check(model.objectMode=="freehand","canvas shortcut selects lasso at \(w)")
   canvas.keyDown(with:key(.keyDown," "));canvas.keyUp(with:key(.keyUp," "));check(model.objectMode=="freehand","temporary pan retains selected tool at \(w)")
   model.selectCanvasTool("pan");settle(host);check(window.firstResponder===canvas,"palette returns keyboard focus to canvas at \(w)")
   canvas.setZoom(2);settle(host);check(abs(canvas.fit.width-original.width*2)<0.01,"2x image width at \(w)");check(abs(model.figureZoom-2)<0.001,"gesture zoom publishes toolbar ratio at \(w)")
   let p=NSPoint(x:canvas.bounds.midX+10,y:canvas.bounds.midY+10),old=canvas.fit,relative=NSPoint(x:(p.x-old.minX)/old.width,y:(p.y-old.minY)/old.height)
   canvas.setZoom(3,anchor:p);settle(host);check(abs((p.x-canvas.fit.minX)/canvas.fit.width-relative.x)<0.00001,"zoom preserves horizontal pointer anchor at \(w)")
   check(abs((p.y-canvas.fit.minY)/canvas.fit.height-relative.y)<0.00001,"zoom preserves vertical pointer anchor at \(w)")
   let object:[String:Any]=["bounds":[0.2,0.3,0.1,0.2]],r=canvas.rect(object);check(abs((r.minX-canvas.fit.minX)/canvas.fit.width-0.2)<0.00001,"selection coordinates follow magnification at \(w)")
   check(edits==0,"zoom performs no scientific edits or model calls at \(w)")
   model.fitFigure();settle(host);check(canvas.fit==original && canvas.pan == .zero,"fit button restores centered viewport at \(w)")
   canvas.setZoom(100);check(canvas.zoom==8,"upper bound 800 percent at \(w)");canvas.setZoom(0.01);check(canvas.zoom==0.25,"lower bound 25 percent at \(w)")
   model.fitFigure();settle(host)
   let bitmap=host.bitmapImageRepForCachingDisplay(in:host.bounds)!;host.cacheDisplay(in:host.bounds,to:bitmap);try bitmap.representation(using:.png,properties:[:])!.write(to:root.appendingPathComponent("outputs/v\(version)/zoom-layout-\(Int(w)).png"))
   model.appearance="dark";settle(host)
   let dark=host.bitmapImageRepForCachingDisplay(in:host.bounds)!;host.cacheDisplay(in:host.bounds,to:dark);try dark.representation(using:.png,properties:[:])!.write(to:root.appendingPathComponent("outputs/v\(version)/canvas-dark-\(Int(w)).png"))
   model.appearance="light";settle(host)
   window.contentView=nil;window.close()
  }
  check(try Data(contentsOf:URL(fileURLWithPath:source))==before,"source PNG unchanged by all viewport actions")
  try JSONSerialization.data(withJSONObject:["passed":checks.count,"checks":checks],options:.prettyPrinted).write(to:root.appendingPathComponent("outputs/v\(version)/zoom-native-checks.json"));print("Passed \(checks.count) native zoom checks")
  var libraryRenders:[String]=[]
  for (outerWidth,sidebar,active) in [(1320.0,true,false),(1320.0,false,false),(560.0,true,false),(560.0,true,true)]{
   let model=WorkspaceModel();model.sidebarVisible=sidebar;model.appearance="light"
   var selection="fixture-b",archived=false,navigation=false
   let view=LiteratureLibraryView.layoutFixture(projectID:Binding(get:{selection},set:{selection=$0}),showArchived:Binding(get:{archived},set:{archived=$0}),navigation:Binding(get:{navigation},set:{navigation=$0}),activeJob:active)
   let width=outerWidth-59,host=NSHostingView(rootView:view.environmentObject(model).frame(width:width,height:600))
   let window=NSWindow(contentRect:NSRect(x:0,y:0,width:width,height:600),styleMask:.borderless,backing:.buffered,defer:false);window.isReleasedWhenClosed=false;window.contentView=host;settle(host)
   let tag="\(Int(outerWidth))-\(sidebar ? "sidebar":"collapsed")-\(active ? "active":"completed")"
   let bitmap=host.bitmapImageRepForCachingDisplay(in:host.bounds)!;host.cacheDisplay(in:host.bounds,to:bitmap);try bitmap.representation(using:.png,properties:[:])!.write(to:root.appendingPathComponent("outputs/v\(version)/literature-layout-\(tag).png"))
   libraryRenders.append("literature-layout-\(tag).png")
   window.contentView=nil;window.close()
  }
  try JSONSerialization.data(withJSONObject:["rendered":libraryRenders.count,"screenshots":libraryRenders,"fixture":"synthetic UI-only; core disconnected","accessibility":"Offscreen SwiftUI does not expose an AX tree here; installed-app verification required","GUIAcceptance":false],options:.prettyPrinted).write(to:root.appendingPathComponent("outputs/v\(version)/literature-native-layout.json"));print("Rendered \(libraryRenders.count) native literature layout states for visual review")
 }
}
