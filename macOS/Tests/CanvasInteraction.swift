import SwiftUI
import AppKit

@main struct CanvasInteractionTests {
 @MainActor static func main() throws {
  _ = NSApplication.shared;NSApp.setActivationPolicy(.prohibited)
  let root=URL(fileURLWithPath:FileManager.default.currentDirectoryPath)
  let projectVersion=(try JSONSerialization.jsonObject(with:Data(contentsOf:root.appendingPathComponent("package.json"))) as! [String:Any])["version"] as! String
  LocaleText.shared.configure(language:"zh-Hans")
  var checks:[String]=[]
  func check(_ value:Bool,_ label:String){if !value{fatalError(label)};checks.append(label)}
  func near(_ a:CGFloat,_ b:CGFloat)->Bool {abs(a-b)<0.0001}
  let page=CGSize(width:180,height:145)
  let neighbour=CGRect(x:70,y:20,width:40,height:30)
  let edge=CanvasGeometry.snap(CGRect(x:70.8,y:70,width:30,height:30),others:[neighbour],page:page,scale:4,resize:false,enabled:true)
  check(near(edge.frame.minX,70) && !edge.guides.isEmpty,"edge alignment and guides")
  let center=CanvasGeometry.snap(CGRect(x:79.2,y:70,width:20,height:30),others:[neighbour],page:page,scale:4,resize:false,enabled:true)
  check(near(center.frame.midX,90),"center alignment")
  let gutter=CanvasGeometry.snap(CGRect(x:113.7,y:20,width:30,height:30),others:[neighbour],page:page,scale:4,resize:false,enabled:true)
  check(near(gutter.frame.minX,113),"standard gutter alignment")
  let between=CanvasGeometry.snap(CGRect(x:51.4,y:40,width:20,height:20),others:[CGRect(x:10,y:40,width:20,height:20),CGRect(x:90,y:40,width:20,height:20)],page:page,scale:3,resize:false,enabled:true)
  check(near(between.frame.minX,50),"equal gaps between neighbours")
  let free=CGRect(x:23.37,y:48.12,width:32.4,height:25.8)
  check(CanvasGeometry.snap(free,others:[neighbour],page:page,scale:4,resize:false,enabled:false).frame==free,"modifier disables grid and magnets")
  let resized=CanvasGeometry.snap(CGRect(x:20,y:45,width:49.2,height:30),others:[neighbour],page:page,scale:4,resize:true,enabled:true)
  check(near(resized.frame.maxX,70) && near(resized.frame.minX,20),"resize preserves fixed corner and snaps edge")
  let bounds=CanvasGeometry.constrain(CGRect(x:-3,y:200,width:500,height:2),page:page,minHeight:15)
  check(bounds==CGRect(x:0,y:130,width:180,height:15),"bounds and minimum panel dimensions")
  let sample=try JSONSerialization.jsonObject(with:Data(contentsOf:root.appendingPathComponent("outputs/v\(projectVersion)/assembly-sample.json"))) as! [String:Any]
  let fixture=try JSONSerialization.jsonObject(with:Data(contentsOf:URL(fileURLWithPath:sample["dataRoot"] as! String).appendingPathComponent("ui-fixture.json"))) as! [String:Any]
  var doc=AssemblyDocument(fixture.object("editor"));doc.panels[0].frame=CGRect(x:20,y:20,width:40,height:30);doc.panels[1].frame=CGRect(x:90,y:80,width:40,height:30)
  let canvas=AssemblyCanvasView(frame:NSRect(x:0,y:0,width:900,height:600));canvas.configure(doc,selected:nil,snap:true)
  var committed:[CGRect]=[];canvas.onCommit={_,frame in committed.append(frame)}
  let decoded=canvas.imageDecodeCount,r=canvas.screen(doc.panels[0].frame),start=CGPoint(x:r.midX,y:r.midY)
  canvas.begin(at:start)
  var noInterimCommits=true
  for i in 1...100 {canvas.move(to:CGPoint(x:start.x+CGFloat(i)/5,y:start.y+CGFloat(i)/10),bypass:true);noInterimCommits = noInterimCommits && committed.isEmpty}
  check(noInterimCommits,"100 pointer updates do not publish")
  canvas.finish()
  check(committed.count==1 && canvas.commitCount==1,"one commit per completed drag")
  check(near(committed[0].minX,20+20/canvas.scale) && near(committed[0].minY,20+10/canvas.scale),"stable viewport coordinates have no feedback drift")
  check(canvas.imageDecodeCount==decoded,"drag never decodes or reloads images")
  let moved=canvas.screen(committed[0]);canvas.begin(at:CGPoint(x:moved.maxX,y:moved.maxY))
  for i in 1...100 {canvas.move(to:CGPoint(x:moved.maxX+CGFloat(i)/4,y:moved.maxY+CGFloat(i)/5),bypass:true)}
  canvas.finish();check(committed.count==2 && committed[1].width>committed[0].width,"resize commits once")
  var batches:[[UUID:CGRect]]=[];canvas.onResize={batches.append($0)}
  let viewport=canvas.bounds,viewScale=canvas.scale,viewOrigin=canvas.origin,oldFrames=canvas.document!.panels.map{$0.frame}
  canvas.zoom(0.8,at:CGPoint(x:320,y:200))
  check(canvas.scale==viewScale && canvas.origin==viewOrigin && canvas.bounds==viewport,"image shrink leaves canvas bounds, grid scale and origin unchanged")
  check(near(canvas.document!.panels[0].frame.width,oldFrames[0].width*0.8) && canvas.document!.panels[1].frame==oldFrames[1],"selected image alone is resized")
  check(batches.count==1,"image resize is one undoable document edit")
  canvas.configure(canvas.document!,selected:nil,snap:true);let allFrames=canvas.document!.panels.map{$0.frame};canvas.zoom(0.8,at:.zero)
  check(zip(canvas.document!.panels.map{$0.frame},allFrames).allSatisfy{near($0.width,$1.width*0.8)},"without a selection all images resize together")
  check(canvas.scale==viewScale && canvas.origin==viewOrigin,"group resizing leaves the grid fixed")
  let batchCount=batches.count;canvas.beginImageScale();for _ in 0..<30{canvas.zoom(1.002,at:.zero)}
  check(batches.count==batchCount,"pinch gesture does not publish intermediate model updates")
  canvas.finishImageScale();check(batches.count==batchCount+1,"pinch commits once on completion")
  let origin=canvas.origin;canvas.begin(at:CGPoint(x:400,y:300),pan:true);canvas.move(to:CGPoint(x:500,y:350));canvas.finish()
  check(near(canvas.origin.x,origin.x+100) && near(canvas.origin.y,origin.y+50) && committed.count==2,"pan moves viewport without editing document")
  let current=canvas.screen(canvas.document!.panels[0].frame);canvas.begin(at:CGPoint(x:current.midX,y:current.midY));canvas.move(to:CGPoint(x:current.midX+40,y:current.midY+20));canvas.finish(cancel:true)
  check(committed.count==2,"Escape cancels unsaved drag")
  let beforeCenter=canvas.origin;canvas.centerImages();check(canvas.origin==beforeCenter && canvas.scale==viewScale,"centering changes images rather than canvas geometry")

  func settle(_ view:NSView){for _ in 0..<8{RunLoop.current.run(until:Date(timeIntervalSinceNow:0.02));view.layoutSubtreeIfNeeded();view.displayIfNeeded()}}
  func editors(_ view:NSView)->[ChatTextView] {([view as? ChatTextView].compactMap{$0})+view.subviews.flatMap{editors($0)}}
  for width in [1100.0,560.0] {
   let model=WorkspaceModel();model.apply(fixture.object("session"));model.workspaces=[Entry(raw:["id":model.selectedID,"title":"QA public data"])];model.draft="继续修改坐标轴";model.showingHistory=false;model.appearance="light"
   let view=NSHostingView(rootView:WorkspaceView(connectsToCore:false).environmentObject(model).frame(width:width,height:700));let window=NSWindow(contentRect:NSRect(x:0,y:0,width:width,height:700),styleMask:.borderless,backing:.buffered,defer:false);window.isReleasedWhenClosed=false;window.contentView=view;settle(view)
   let editor=editors(view).first!;editor.setSelectedRange(NSRange(location:2,length:0));let before=editor.convert(editor.bounds,to:nil)
   model.navigating=true;model.workspace["agentMode"]=true;settle(view);model.navigating=false;settle(view)
   check(editors(view).first === editor,"Agent preserves input instance at \(width)")
   check(editor.selectedRange().location==2,"Agent preserves caret at \(width)")
   check(near(editor.convert(editor.bounds,to:nil).minY,before.minY),"Agent leaves composer position unchanged at \(width)")
   editor.setMarkedText("正在输入",selectedRange:NSRange(location:4,length:0),replacementRange:NSRange(location:NSNotFound,length:0));settle(view)
   model.workspace["agentMode"]=false;settle(view)
   check(editor.hasMarkedText(),"Agent preserves active IME composition at \(width)")
   model.navigating=true;model.draft="";model.apply(["id":"qa-new","title":"新聊天","figures":[],"datasets":[],"messages":[]]);model.navigating=false;settle(view)
   check(editor.string.isEmpty && !editor.hasMarkedText(),"new conversation clears the old IME draft at \(width)")
   check(editors(view).first === editor,"new conversation preserves input instance at \(width)")
   check(near(editor.convert(editor.bounds,to:nil).minY,before.minY),"new conversation leaves composer position unchanged at \(width)")
   window.contentView=nil;window.close()
  }
  let report:[String:Any]=["passed":checks.count,"checks":checks,"gestures":200,"commits":canvas.commitCount,"imageDecodesDuringGestures":canvas.imageDecodeCount-decoded,"scope":"isolated native components, no live app or OS input automation"]
  try JSONSerialization.data(withJSONObject:report,options:[.prettyPrinted,.sortedKeys]).write(to:root.appendingPathComponent("outputs/v\(projectVersion)/native-interaction-tests.json"));print("PASS: \(checks.count) native geometry, gesture and composer checks")
 }
}
