import Foundation

@main enum StoreSelectedInputsTests {
    static func main() async throws {
        let test=URL(fileURLWithPath:CommandLine.arguments[1],isDirectory:true)
        let manager=FileManager.default
        let source=test.appendingPathComponent("synthetic-source",isDirectory:true)
        let root=test.appendingPathComponent("synthetic-container",isDirectory:true)
        let nested=source.appendingPathComponent("figures/trial",isDirectory:true)
        try manager.createDirectory(at:nested,withIntermediateDirectories:true)
        let csv=nested.appendingPathComponent("cycle.csv"), sidecar=nested.appendingPathComponent("cycle.metadata.json")
        let csvData=Data("cycle,capacity\n1,132\n2,128\n".utf8)
        try csvData.write(to:csv)
        try Data("{\"units\":{\"capacity\":\"mAh\"}}".utf8).write(to:sidecar)
        let unselected=test.appendingPathComponent("outside.csv")
        try Data("outside the selected directory".utf8).write(to:unselected)
        let link=nested.appendingPathComponent("escape.csv")
        try manager.createSymbolicLink(at:link,withDestinationURL:unselected)

        let selected=try StoreSelectedInputs.file(csv,root:root,maxBytes:StoreSelectedInputs.dataBytes)
        precondition(selected.url.lastPathComponent==csv.lastPathComponent && selected.url != csv)
        let copied=try Data(contentsOf:selected.url)
        precondition(copied==csvData)
        selected.release()
        precondition(!manager.fileExists(atPath:selected.url.path))

        do {
            let unexpected=try StoreSelectedInputs.file(link,root:root,maxBytes:StoreSelectedInputs.dataBytes)
            unexpected.release()
            fatalError("Direct symbolic link should not become a transfer")
        } catch {}
        do {
            let unexpected=try StoreSelectedInputs.file(csv,root:root,maxBytes:1)
            unexpected.release()
            fatalError("Transfer must enforce the input size limit")
        } catch {}

        let folder=try StoreSelectedInputs.dataFolder(source,root:root)
        let transfer=folder.url.appendingPathComponent("figures/trial")
        let folderBytes=try Data(contentsOf:transfer.appendingPathComponent("cycle.csv"))
        let sidecarBytes=try Data(contentsOf:transfer.appendingPathComponent("cycle.metadata.json"))
        let originalSidecar=try Data(contentsOf:sidecar)
        precondition(folderBytes==csvData && sidecarBytes==originalSidecar)
        precondition(!manager.fileExists(atPath:transfer.appendingPathComponent("escape.csv").path))
        let databasePaths=try StoreSelectedInputs.databaseFolderFiles(source).map{$0.1}
        precondition(databasePaths==["figures/trial/cycle.csv"])
        folder.release()
        let original=try Data(contentsOf:csv)
        precondition(original==csvData)
        print("PASS selected paths, byte identity, sidecar layout, link boundary, size limit and transient cleanup")
        try await databaseImportReview(test,source:source,root:root)
    }

    static func databaseImportReview(_ test:URL,source:URL,root:URL) async throws {
        let fm=FileManager.default
        let oversize=source.appendingPathComponent("figures/trial/too-large.csv")
        precondition(fm.createFile(atPath:oversize.path,contents:nil))
        let file=try FileHandle(forWritingTo:oversize)
        try file.truncate(atOffset:UInt64(StoreSelectedInputs.dataBytes)+1)
        try file.close()
        var stagedPath=""
        do {
            let request=try await DatabaseImportRequest.prepare(project:"database-a",selection:[source],storeRoot:root)
            precondition(request.urls.count==1 && request.skipped.count==1)
            precondition(request.skipped[0].path=="synthetic-source/figures/trial/too-large.csv" && request.skipped[0].reason.contains("100 MB"))
            var plan=DatabaseImportPlan(projectID:request.projectID,urls:request.urls,folders:request.folders)
            let queued=plan.begin()
            let rows=plan.arguments(for:queued)["files"] as! [[String:Any]]
            precondition(rows.count==1 && (rows[0]["folder"] as? [String:String])?["relative"]=="figures/trial/cycle.csv")
            stagedPath=request.urls[0].path
            precondition(fm.fileExists(atPath:stagedPath))
        }
        precondition(!fm.fileExists(atPath:stagedPath) && fm.fileExists(atPath:oversize.path))
        print("PASS mixed folder: valid file kept, full relative path and reason for skip, only accepted member in import, cleanup on dismissal")

        let rejected=test.appendingPathComponent("all-oversize")
        try fm.createDirectory(at:rejected,withIntermediateDirectories:true)
        try fm.moveItem(at:oversize,to:rejected.appendingPathComponent(oversize.lastPathComponent))
        let allSkipped=try await DatabaseImportRequest.prepare(project:"database-a",selection:[rejected],storeRoot:root)
        precondition(allSkipped.urls.isEmpty && allSkipped.folders.isEmpty && allSkipped.skipped.count==1)
        print("PASS all unreadable: zero selectable or linkable files, reason retained")

        let empty=test.appendingPathComponent("notes-only")
        try fm.createDirectory(at:empty,withIntermediateDirectories:true)
        try Data("not a dataset".utf8).write(to:empty.appendingPathComponent("readme.md"))
        for store in [root,nil] as [URL?] {
            let mixed=try await DatabaseImportRequest.prepare(project:"database-a",selection:[empty,source],storeRoot:store)
            precondition(!mixed.urls.isEmpty && mixed.skipped.contains { $0.path=="notes-only" })
            let justEmpty=try await DatabaseImportRequest.prepare(project:"database-a",selection:[empty],storeRoot:store)
            precondition(justEmpty.urls.isEmpty && justEmpty.skipped.count==1)
        }
        print("PASS folders without data preserve other selected folders in sandbox and local layouts")

        let roots=["Batch1/A/Lab","Batch2/A/Lab","B/Lab"].map{test.appendingPathComponent($0)}
        let display=["Batch1/A/Lab","Batch2/A/Lab","B/Lab"]
        for folder in roots {
            let sub=folder.appendingPathComponent("series")
            try fm.createDirectory(at:sub,withIntermediateDirectories:true)
            try Data("x,y\n1,2\n".utf8).write(to:sub.appendingPathComponent("step.csv"))
        }
        let large=roots[0].appendingPathComponent("series/skip.csv")
        precondition(fm.createFile(atPath:large.path,contents:nil))
        let handle=try FileHandle(forWritingTo:large)
        try handle.truncate(atOffset:UInt64(StoreSelectedInputs.dataBytes)+1)
        try handle.close()
        let standalone=test.appendingPathComponent("step.csv")
        try Data("x,y\n3,4\n".utf8).write(to:standalone)
        for store in [root,nil] as [URL?] {
            let req=try await DatabaseImportRequest.prepare(project:"qa",selection:roots+[standalone],storeRoot:store)
            var plan=DatabaseImportPlan(projectID:"qa",urls:req.urls,folders:req.folders,folderDisplayNames:req.folderDisplayNames)
            let titles=Set(plan.items.map{plan.displayName(for:$0)})
            precondition(display.allSatisfy{titles.contains($0+"/series/step.csv")})
            precondition(titles.contains("step.csv"))
            if store != nil {precondition(req.skipped.contains{$0.path=="Batch1/A/Lab/series/skip.csv"})}
            let snapshot=plan.begin()
            let folders=(plan.arguments(for:snapshot)["files"] as! [[String:Any]]).compactMap{$0["folder"] as? [String:String]}
            precondition(folders.allSatisfy{$0["name"]=="Lab" && Set($0.keys)==Set(["key","name","relative"])})
            precondition(Set(folders.compactMap{$0["key"]}).count==3)
        }
        print("PASS identical selected roots disambiguated at different depths in local and sandbox queues; skipped and standalone labels checked; archive folder fields unchanged")

        let overflowing=test.appendingPathComponent("too-many")
        try fm.createDirectory(at:overflowing,withIntermediateDirectories:true)
        for i in 0...200 { _=fm.createFile(atPath:overflowing.appendingPathComponent("\(i).csv").path,contents:nil) }
        let staging=root.appendingPathComponent("cache/selected-inputs")
        let before=try Set(fm.contentsOfDirectory(atPath:staging.path))
        do {
            _=try await DatabaseImportRequest.prepare(project:"database-a",selection:[source,overflowing],storeRoot:root)
            fatalError("Truncated folder scan cannot yield an import request")
        } catch {
            precondition(error.localizedDescription.contains("200"))
        }
        let after=try Set(fm.contentsOfDirectory(atPath:staging.path))
        precondition(before==after)
        print("PASS folder size limit rejects incomplete enumeration and cleans all staged copies")
    }
}
