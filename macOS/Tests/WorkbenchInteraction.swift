import AppKit
import Foundation
@main struct WorkbenchInteraction {
 @MainActor static func main() throws {
  _ = NSApplication.shared;NSApp.setActivationPolicy(.prohibited)
  let root=URL(fileURLWithPath:FileManager.default.currentDirectoryPath)
  let version=(try JSONSerialization.jsonObject(with:Data(contentsOf:root.appendingPathComponent("package.json"))) as! [String:Any]).string("version")
  let fixture=try JSONSerialization.jsonObject(with:Data(contentsOf:root.appendingPathComponent("outputs/v\(version)/workbench-fixture.json"))) as! [String:Any]
  var checks:[String]=[];func check(_ good:Bool,_ message:String){precondition(good,message);checks.append(message)}
  let scene=fixture.object("workbench"),p=scene.objects("objects").first{$0.string("kind")=="point" && $0.int("index")==3}!
  for size in [NSSize(width:900,height:650),NSSize(width:530,height:280)] {
   let win=NSWindow(contentRect:NSRect(origin:.zero,size:size),styleMask:.borderless,backing:.buffered,defer:false);win.isReleasedWhenClosed=false
   let view=FigureHitView(frame:NSRect(origin:.zero,size:size));win.contentView=view;view.scene=scene;view.image=PreviewImages.load(fixture.object("session").object("artifact").string("preview"),pixels:1200)
   var calls:[(String?,[Int]?)]=[];view.select={calls.append(($0,$1))}
   func event(_ type:NSEvent.EventType,_ q:NSPoint)->NSEvent {NSEvent.mouseEvent(with:type,location:view.convert(q,to:nil),modifierFlags:[],timestamp:0,windowNumber:win.windowNumber,context:nil,eventNumber:0,clickCount:1,pressure:1)!}
   view.mouseDown(with:event(.leftMouseDown,view.point(p)));view.mouseUp(with:event(.leftMouseUp,view.point(p)));check(calls.last?.0==p.string("id"),"real point target at \(Int(size.width))px")
   view.mode="curve";view.mouseDown(with:event(.leftMouseDown,view.point(p)));view.mouseUp(with:event(.leftMouseUp,view.point(p)));check(calls.last?.0=="curve:"+p.string("series"),"curve selected from same measured point")
   let legend=scene.objects("objects").first{$0.string("kind")=="legend"}!;let lr=view.rect(legend);view.mouseDown(with:event(.leftMouseDown,NSPoint(x:lr.minX+1,y:lr.minY+1)));view.mouseUp(with:event(.leftMouseUp,NSPoint(x:lr.minX+1,y:lr.minY+1)));check(calls.last?.0==legend.string("id"),"actual legend hit rectangle")
   view.enabled=false;let n=calls.count;view.mouseDown(with:event(.leftMouseDown,view.point(p)));view.mouseUp(with:event(.leftMouseUp,view.point(p)));check(calls.count==n,"busy state prevents stale edits")
   win.contentView=nil;win.close()
  }
  let roi=try JSONSerialization.jsonObject(with:Data(contentsOf:root.appendingPathComponent("outputs/v\(version)/roi-validation.json"))) as! [String:Any]
  let win=NSWindow(contentRect:NSRect(x:0,y:0,width:900,height:500),styleMask:.borderless,backing:.buffered,defer:false);win.isReleasedWhenClosed=false;let view=FigureHitView(frame:NSRect(x:0,y:0,width:900,height:500));win.contentView=view;view.scene=roi.object("workbench");view.mode="point";let im=view.scene.objects("objects").first{$0.string("kind")=="image"}!,r=view.rect(im);var picked:[Int]?,commits=0;view.select={_,v in picked=v;commits+=1}
  func event(_ type:NSEvent.EventType,_ q:NSPoint)->NSEvent{NSEvent.mouseEvent(with:type,location:view.convert(q,to:nil),modifierFlags:[],timestamp:0,windowNumber:win.windowNumber,context:nil,eventNumber:0,clickCount:1,pressure:1)!}
  let a=NSPoint(x:r.minX+r.width*0.2,y:r.minY+r.height*0.2),b=NSPoint(x:r.minX+r.width*0.6,y:r.minY+r.height*0.6);view.mouseDown(with:event(.leftMouseDown,a));for _ in 0..<100{view.mouseDragged(with:event(.leftMouseDragged,b))};check(commits==0,"ROI drag has no intermediate model/core calls");view.mouseUp(with:event(.leftMouseUp,b));check(commits==1 && picked?.count==4,"ROI commits exactly once in source pixel coordinates");check(picked![0]<picked![2] && picked![1]<picked![3],"ROI pixel bounds have positive area");win.contentView=nil;win.close()
  try JSONSerialization.data(withJSONObject:["checks":checks,"passed":checks.count],options:.prettyPrinted).write(to:root.appendingPathComponent("outputs/v\(version)/workbench-native-checks.json"));print("Passed \(checks.count) native interaction checks")
 }
}
