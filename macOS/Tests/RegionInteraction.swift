import SwiftUI
import AppKit
@main struct RegionInteraction {
 @MainActor static func main() throws {
  _ = NSApplication.shared;NSApp.setActivationPolicy(.prohibited)
  let root=URL(fileURLWithPath:FileManager.default.currentDirectoryPath),version=(try JSONSerialization.jsonObject(with:Data(contentsOf:root.appendingPathComponent("package.json"))) as! [String:Any]).string("version")
  let fixture=try JSONSerialization.jsonObject(with:Data(contentsOf:root.appendingPathComponent("outputs/v\(version)/region-ui-fixture.json"))) as! [String:Any]
  var checks:[String]=[];func check(_ value:Bool,_ label:String){precondition(value,label);checks.append(label)}
  func settle(_ view:NSView){for _ in 0..<6{RunLoop.current.run(until:Date(timeIntervalSinceNow:0.02));view.layoutSubtreeIfNeeded();view.displayIfNeeded()}}
  func figures(_ view:NSView)->[FigureHitView]{([view as? FigureHitView].compactMap{$0})+view.subviews.flatMap{figures($0)}}
  func editors(_ view:NSView)->[ChatTextView]{([view as? ChatTextView].compactMap{$0})+view.subviews.flatMap{editors($0)}}
  for (w,h,dark) in [(1320.0,850.0,false),(560.0,540.0,false),(1320.0,850.0,true)] {
   let model=WorkspaceModel();model.apply(fixture.object("session"));model.workbench=fixture.object("workbench");model.appearance=dark ? "dark":"light";model.objectMode="point";model.focusMode="chart";model.draft="把选中的这些点改成红色五角星"
   NSApp.appearance=NSAppearance(named:dark ? .darkAqua:.aqua)
   let host=NSHostingView(rootView:WorkspaceView(connectsToCore:false).environmentObject(model).frame(width:w,height:h)),window=NSWindow(contentRect:NSRect(x:0,y:0,width:w,height:h),styleMask:.borderless,backing:.buffered,defer:false);window.isReleasedWhenClosed=false;window.contentView=host;settle(host)
   let view=figures(host).first!,editor=editors(host).first!,image=view.picture.image,frame=view.fit,inputFrame=editor.convert(editor.bounds,to:host)
   var calls=0,region:[Double]?,picked:String?,add=false;view.select={id,_ in calls+=1;picked=id};view.pick={id,multi in calls+=1;picked=id;add=multi};view.selectRegion={r in calls+=1;region=r}
   func event(_ type:NSEvent.EventType,_ q:NSPoint,_ flags:NSEvent.ModifierFlags=[])->NSEvent{NSEvent.mouseEvent(with:type,location:view.convert(q,to:nil),modifierFlags:flags,timestamp:0,windowNumber:window.windowNumber,context:nil,eventNumber:0,clickCount:1,pressure:1)!}
   let points=view.scene.objects("objects").filter{$0.string("kind")=="point"},p=points[5],q=view.point(p)
   view.mouseDown(with:event(.leftMouseDown,q));check(calls==0,"mouse down waits for click-or-drag at \(w)");view.mouseUp(with:event(.leftMouseUp,q));check(picked==p.string("id"),"single point resolves correctly at \(w)")
   view.mouseDown(with:event(.leftMouseDown,q,[.option,.command]));view.mouseUp(with:event(.leftMouseUp,q,[.option,.command]));check(picked=="curve:"+p.string("series") && add,"modifier selects an additional whole series at \(w)")
   let a=NSPoint(x:frame.minX+frame.width*0.25,y:frame.minY+frame.height*0.25),b=NSPoint(x:frame.minX+frame.width*0.55,y:frame.minY+frame.height*0.6),before=calls
   view.mouseDown(with:event(.leftMouseDown,b));for _ in 0..<200{view.mouseDragged(with:event(.leftMouseDragged,a))};check(calls==before,"200 drag frames make zero core calls at \(w)");check(view.picture.image === image && view.fit==frame,"drag preserves image and plot size at \(w)");view.mouseUp(with:event(.leftMouseUp,a));check(calls==before+1 && abs(region![0]-0.25)<0.00001 && abs(region![2]-0.3)<0.00001,"reverse drag commits once in normalized coordinates at \(w)")
   view.mode="freehand";var stroke:[String:Any]?;view.selectStroke={s in calls+=1;stroke=s}
   let p0=NSPoint(x:frame.minX+frame.width*0.2,y:frame.minY+frame.height*0.3),p1=NSPoint(x:frame.minX+frame.width*0.6,y:p0.y),p2=NSPoint(x:p1.x,y:frame.minY+frame.height*0.6),p3=NSPoint(x:p0.x,y:p2.y),strokeBefore=calls
   view.mouseDown(with:event(.leftMouseDown,p0));for p in [p1,p2,p3,p0]{view.mouseDragged(with:event(.leftMouseDragged,p))};check(calls==strokeBefore,"freehand gesture stays local until release at \(w)");view.mouseUp(with:event(.leftMouseUp,p0));check(calls==strokeBefore+1 && stroke?["closed"] as? Bool == true && (stroke?["points"] as? [[Double]])?.count==5,"closed freehand commits real vertices once at \(w)")
   view.mode="brush";view.mouseDown(with:event(.leftMouseDown,p0));view.mouseDragged(with:event(.leftMouseDragged,p1));view.mouseUp(with:event(.leftMouseUp,p1));check(stroke?["closed"] as? Bool == false,"horizontal brush stroke does not require a rectangle at \(w)")
   check(view.picture.image === image && view.fit==frame,"freehand does not redraw or resize the plot at \(w)")
   view.mode="sketch";var drawn:[String:Any]?;let sketchBefore=calls
   view.selectSketch={s in calls+=1;drawn=s}
   view.mouseDown(with:event(.leftMouseDown,p0));for _ in 0..<120{view.mouseDragged(with:event(.leftMouseDragged,p1))};check(calls==sketchBefore,"sketch drag sends no per-frame requests at \(w)");view.mouseUp(with:event(.leftMouseUp,p1));check(calls==sketchBefore+1 && drawn != nil && view.selection.string("kind")=="sketch","sketch commits once with visible local draft at \(w)");check(view.picture.image === image && view.fit==frame,"sketch preserves cached figure and geometry at \(w)")
   view.mode="point"
   model.figureSelection=["id":"multi","kind":"multi","label":"已选 2 个组件","targets":[points[5],points[8]]];settle(host)
   check(figures(host).first === view && editors(host).first === editor,"selection preserves native canvas and editor identity at \(w)");check(view.fit==frame && editor.convert(editor.bounds,to:host)==inputFrame,"selection does not move canvas or composer at \(w)");check(view.picture.image === image && !model.busy && !model.navigating,"selection never reloads image or toggles global busy state at \(w)")
   for i in 0..<40{model.figureSelection=points[i%points.count];settle(host)}
   check(view.picture.image === image && view.fit==frame,"40 repeated selection updates preserve cached image and geometry at \(w)")
   model.figureSelection=["id":"multi","kind":"multi","label":"已选 2 条曲线","targets":Array(view.scene.objects("objects").filter{$0.string("kind")=="curve"}.prefix(2))];settle(host)
   let bitmap=host.bitmapImageRepForCachingDisplay(in:host.bounds)!;host.cacheDisplay(in:host.bounds,to:bitmap);try bitmap.representation(using:.png,properties:[:])!.write(to:root.appendingPathComponent("outputs/v\(version)/selection-\(Int(w))-\(dark ? "dark":"light").png"))
   window.contentView=nil;window.close()
  }
  try JSONSerialization.data(withJSONObject:["passed":checks.count,"checks":checks],options:.prettyPrinted).write(to:root.appendingPathComponent("outputs/v\(version)/selection-native-checks.json"));print("Passed \(checks.count) native selection and stability checks")
 }
}
