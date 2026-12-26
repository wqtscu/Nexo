import AppKit
import SwiftUI

@main struct DatabaseContextPresentationTests {
    @MainActor static func layout(_ host: NSView, passes: Int) {
        for _ in 0..<passes {
            RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.02))
            host.layoutSubtreeIfNeeded()
        }
    }

    @MainActor static func main() async throws {
        var failures=0
        func check(_ value:Bool,_ label:String){print("\(value ? "PASS":"FAIL") \(label)");if !value{failures+=1}}
        check(DatabaseContextPresentation.display(0)=="0","zero is displayed as measured zero, not missing")
        check(DatabaseContextPresentation.display(NSNull())=="未记录","null remains unknown")
        check(DatabaseContextPresentation.display("")=="未记录","empty value remains unknown")
        check(DatabaseContextPresentation.status("planned")=="计划中","planned records cannot be labeled completed")
        check(DatabaseContextPresentation.method("pca")=="PCA 探索性降维","PCA remains exploratory")
        let explicit:[String:Any]=["linkedRecords":[["id":"sample"],["id":"protocol","entryType":"protocol"]],
                                  "folderRecords":[["id":"sample"],["id":"archived","status":"archived"],["id":"folder-sample"]]]
        check(DatabaseContextPresentation.analysisRecords(for:explicit)==["sample","folder-sample"],
              "one-click analysis uses unique active experiment links, including folder links")
        let record:[String:Any]=[
            "id":"synthetic-record","revision":3,"title":"合成电池记录 · 非实测","status":"planned","reviewState":"confirmed",
            "notes":"计划采用公开方法。当前数据仅用于界面验收，尚未完成实验。",
            "structuredExperiment":["schemaVersion":1,"domain":"battery","sampleId":"SIM-01","experimentalUnitId":"","replicateKind":"unknown","fields":["temperature":0],"steps":[["id":"step-1","type":"mix","values":["duration":30],"observation":"合成操作"]]],
            "structuredSchema":["fields":[["key":"temperature","label":"环境温度","unit":"°C","type":"number"],["key":"activeMass","label":"活性物质质量","unit":"mg","type":"number"]],"operations":[["id":"mix","title":"混合制浆","fields":[["key":"duration","label":"混合时长","unit":"min","type":"number"]]]]],
            "literatureLinks":[["title":"合成方法依据（非真实文献）","purpose":"method","page":2,"excerpt":"示例原句：搅拌30分钟。","note":"仅作为方法参考；本次实际过程另行填写。"]]
        ]
        let missing=DatabaseContextPresentation.missing(record)
        check(missing.contains{$0.contains("活性物质质量")},"unfilled condition is flagged")
        check(!missing.contains{$0.contains("环境温度")},"numeric zero does not create missingness")
        check(missing.contains{$0.contains("独立实验单元")},"missing experimental unit is visible")
        check(missing.contains{$0.contains("计划或草稿")},"plan is not silently treated as executed evidence")
        check(DatabaseContextPresentation.missing([:]).first?.contains("尚无结构化") == true,"legacy records keep explicit structure gap")
        let snapshot:[String:Any]=["project":["id":"synthetic-project","name":"合成验收项目"],"dataset":["id":"synthetic-data","revision":2,"title":"合成容量数据.csv","rows":6,"sha256":String(repeating:"a",count:64),"fields":["temperature","capacity"],"units":["temperature":"°C","capacity":"mAh"]],"records":[record],"analyses":[],"limitations":["合成数据不用于科研结论。"]]
        _=NSApplication.shared;NSApp.setActivationPolicy(.prohibited)
        let version=ProcessInfo.processInfo.environment["VOLT_TEST_VERSION"] ?? "0.53.0"
        let output=URL(fileURLWithPath:FileManager.default.currentDirectoryPath).appendingPathComponent("outputs/v\(version)/database-workflow")
        for width in [650.0,1000.0] {
            let view=ScrollView{DatabaseContextSnapshotView(snapshot:snapshot).padding(24)}.background(Ink.canvas).frame(width:width,height:1000)
            let host=NSHostingView(rootView:view);host.frame=NSRect(x:0,y:0,width:width,height:1000)
            let window=NSWindow(contentRect:host.frame,styleMask:.borderless,backing:.buffered,defer:false);window.isReleasedWhenClosed=false;window.contentView=host
            layout(host, passes:20)
            check(host.fittingSize.width<=width+1,"context review fits \(Int(width))pt width")
            let bitmap=host.bitmapImageRepForCachingDisplay(in:host.bounds)!;host.cacheDisplay(in:host.bounds,to:bitmap)
            try bitmap.representation(using:.png,properties:[:])!.write(to:output.appendingPathComponent("context-review-\(Int(width)).png"))
            window.contentView=nil
        }
        let m=WorkspaceModel(),n=m.notebook
        n.projectID="synthetic-project"
        let project:[String:Any]=["id":"synthetic-project","kind":"project","revision":1,"payload":["name":"合成验收项目"]]
        let storedRecord:[String:Any]=["id":"synthetic-record","kind":"experiment","revision":3,"project_id":"synthetic-project","payload":["name":"合成电池记录 · 非实测","entryType":"entry","status":"planned"]]
        var item=snapshot.object("dataset");item["rows"]=24
        item["linkedRecords"]=[["id":"synthetic-record","name":"合成电池记录 · 非实测","recordRevision":3,"status":"planned"]]
        item["analyses"]=[["id":"synthetic-analysis","name":"合成描述统计","method":"summary","revision":1]]
        item["linksFingerprint"]="synthetic-fingerprint"
        let key = DatasetArchiveKey(projectID:n.projectID,metadata:item)!
        func response(_ source: DatasetArchiveKey, offset: Int) -> [String: Any] {
            let end = min(offset + DatasetPreviewPage.size, 24)
            return ["dataset_id":source.datasetID,"revision":source.revision,"sha256":source.sha256,"offset":offset,
                    "rows":24,"fields":["temperature","capacity"],"nextOffset":end < 24 ? end as Any : NSNull(),
                    "preview":(offset..<end).map{["temperature":Double($0),"capacity":Double($0)*0.1+1.2]}]
        }
        var calls:[String]=[]
        var matchingPreviewRequest = false
        n.call={method,args in
            calls.append(method)
            if method=="notebookState"{return ["projects":[project],"records":[storedRecord]]}
            if method=="notebookDatabaseState"{return ["datasets":[item]]}
            if method=="notebookDatasetPreview"{
                matchingPreviewRequest = args.string("project_id")==key.projectID && args.string("dataset_id")==key.datasetID &&
                    args.int("revision")==key.revision && args.string("sha256")==key.sha256 && args.int("limit")==20
                return response(key,offset:args.int("offset"))
            }
            return [:]
        }
        for width in [650.0,1180.0] {
            let host=NSHostingView(rootView:ResearchDatabaseView(n:n).environmentObject(m).frame(width:width,height:850))
            host.frame=NSRect(x:0,y:0,width:width,height:850)
            let window=NSWindow(contentRect:host.frame,styleMask:.borderless,backing:.buffered,defer:false);window.isReleasedWhenClosed=false;window.contentView=host
            layout(host, passes:30)
            check(host.fittingSize.width<=width+1,"database workflow fits \(Int(width))pt width")
            let bitmap=host.bitmapImageRepForCachingDisplay(in:host.bounds)!;host.cacheDisplay(in:host.bounds,to:bitmap)
            try bitmap.representation(using:.png,properties:[:])!.write(to:output.appendingPathComponent("database-workflow-\(Int(width)).png"))
            window.contentView=nil
        }
        check(calls.contains("notebookDatasetPreview"),"database render loaded selected data rather than only empty shell")
        check(matchingPreviewRequest,"database requests rows for the archive version and fingerprint displayed")
        check(Set(calls).isSubset(of:["notebookState","notebookDatabaseState","notebookDatasetPreview"]),"opening database does not prepare chat, send, import or change links")
        let pager = DatasetPreviewModel()
        await pager.read(key) { _ in response(key,offset:0) }
        check(pager.state(for:key)?.page?.nextOffset==20,"first page uses the archive's continuation")
        await pager.read(key,offset:20) { _ in
            var wrong = response(key,offset:20)
            wrong["sha256"] = String(repeating:"b",count:64)
            return wrong
        }
        if case .failed? = pager.state(for:key)?.phase {
            check(pager.state(for:key)?.page?.offset==0 && pager.state(for:key)?.offset==20,
                  "a bad fingerprint shows a retry while keeping the last verified page")
        } else {check(false,"a bad fingerprint must fail instead of displaying rows")}
        await pager.read(key,offset:20) { _ in response(key,offset:20) }
        check(pager.state(for:key)?.page?.visibleRows==20..<24 && pager.state(for:key)?.page?.nextOffset==nil,
              "retry keeps the original request and the last page ends at the actual row count")
        var awaitingPage: CheckedContinuation<[String: Any],Never>?
        let slow = Task { await pager.read(key) { _ in await withCheckedContinuation { awaitingPage = $0 } } }
        while awaitingPage == nil { await Task.yield() }
        let other = DatasetArchiveKey(projectID:"new-project",metadata:["id":"other-table","revision":1,"sha256":key.sha256])!
        await pager.read(other) { _ in response(other,offset:0) }
        awaitingPage?.resume(returning:response(key,offset:0))
        await slow.value
        check(pager.state(for:key)==nil && pager.state(for:other)?.page?.offset==0,"a late page cannot repaint another project or table")
        if failures>0{exit(1)}
    }
}
