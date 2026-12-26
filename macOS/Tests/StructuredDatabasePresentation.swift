import AppKit
import SwiftUI
@main struct StructuredDatabasePresentation {
 @MainActor static func main() throws {
  _=NSApplication.shared;NSApp.setActivationPolicy(.prohibited)
  let root=URL(fileURLWithPath:FileManager.default.currentDirectoryPath)
  let version=(try JSONSerialization.jsonObject(with:Data(contentsOf:root.appendingPathComponent("package.json"))) as! [String:Any]).string("version"),out=root.appendingPathComponent("outputs/v\(version)/structured-workflow")
  let catalog=try JSONSerialization.jsonObject(with:Data(contentsOf:root.appendingPathComponent("build/v\(version)/structured-qa/catalog.json"))) as! [String:Any]
  let project:[String:Any]=["id":"demo-project","kind":"project","revision":1,"payload":["name":"合成验收 · 数据结构演示"]]
  let record:[String:Any]=["id":"demo-record","project_id":"demo-project","kind":"experiment","revision":1,"state":"confirmed","payload":["name":"合成电池实验 · 不用于科研结论","entryType":"entry","notes":"合成正文，非真实实验","status":"planned","experimentDate":"2026-11-10","researchLinks":[],"structuredExperiment":["schemaVersion":1,"domain":"battery","role":"researcher","sampleId":"SIM-01","experimentalUnitId":"","replicateKind":"unknown","fields":["temperature":25,"activeMass":3.25],"steps":[["id":"step-a","type":"mix","values":["duration":30,"speed":500],"observation":"仅演示"]]]]]
  let tableRows = (1...6).map { row in ["sample_id":"SIM-\(row)","temperature_C":25,"capacity_mAh":1.2] as [String:Any] }
  let dataset:[String:Any]=["id":"demo-data","title":"合成电池数据.csv","rows":6,"revision":1,"fields":["sample_id","temperature_C","capacity_mAh"],"preview":Array(tableRows.prefix(5)),"sha256":String(repeating:"a",count:64),"source":["source":"synthetic_demonstration"],"linkedRecords":[["id":"demo-record","name":"合成电池实验 · 不用于科研结论"]]]
  let m=WorkspaceModel(),n=m.notebook;n.projectID="demo-project";n.projects=[Entry(raw:project)];n.records=[Entry(raw:record)];n.accept(record);n.domainCatalog=catalog
  var previewLoads=0
  n.call={method,_ in
    if method=="notebookState"{return ["projects":[project],"records":[record]]}
    if method=="notebookDatabaseState"{return ["datasets":[dataset]]}
    if method=="notebookDatasetPreview"{
      previewLoads+=1
      return dataset.merging(["dataset_id":"demo-data","offset":0,"nextOffset":NSNull(),"preview":tableRows]){_,page in page}
    }
    if method=="notebookDomainCatalog"{return catalog}
    return [:]
  }
  func capture<V:View>(_ view:V,_ name:String,_ width:Double)throws {
    let host=NSHostingView(rootView:view.frame(width:width,height:760));host.frame=NSRect(x:0,y:0,width:width,height:760)
    let window=NSWindow(contentRect:host.frame,styleMask:.borderless,backing:.buffered,defer:false);window.isReleasedWhenClosed=false;window.contentView=host
    for _ in 0..<30{RunLoop.current.run(until:Date(timeIntervalSinceNow:0.02));host.layoutSubtreeIfNeeded()}
    guard host.fittingSize.width<=width+1 else{throw NSError(domain:"QA",code:1,userInfo:[NSLocalizedDescriptionKey:"Layout exceeds \(width)"])}
    let bitmap=host.bitmapImageRepForCachingDisplay(in:host.bounds)!;host.cacheDisplay(in:host.bounds,to:bitmap);try bitmap.representation(using:.png,properties:[:])!.write(to:out.appendingPathComponent("\(name)-\(Int(width)).png"));print("PASS \(name) \(Int(width)) points rendered without horizontal growth")
    window.contentView=nil
  }
  for width in [650.0,1180.0] {
    let before=previewLoads
    try capture(ResearchDatabaseView(n:n).environmentObject(m),"database",width)
    guard previewLoads>before,n.issue.isEmpty else {throw NSError(domain:"QA",code:2,userInfo:[NSLocalizedDescriptionKey:"Database fixture failed to load; refuse empty-state screenshot"])}
    // Render the structured component itself. NotebookView owns a live bridge
    // callback and must not overwrite this isolated database fixture callback.
    try capture(ScrollView {VStack(alignment:.leading,spacing:20){Text("合成电池实验 · 不用于科研结论").font(.title);StructuredExperimentView(n:n,showNotes:{},addAttachment:{})}.padding(24)}.background(Ink.canvas).environmentObject(m),"structured",width)
  }
 }
}
