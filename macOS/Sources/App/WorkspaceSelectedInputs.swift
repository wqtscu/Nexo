import Foundation

extension WorkspaceModel {
    func callWithStoreInputs(_ bridge:CoreBridge, _ method:String, _ args:[String:Any],
                             root:URL, timeout:TimeInterval?) async throws -> [String:Any] {
        switch method {
        case "attachWorkflowChatFiles","marketRun":
            let ports=args["files"] as? [String:String] ?? [:]
            let keys=ports.keys.sorted()
            let paths=method=="marketRun" ? keys.compactMap{ports[$0]} : args["paths"] as? [String] ?? []
            guard !paths.isEmpty else {return try await bridge.call(method,args,timeout:timeout)}
            guard paths.count<=12 else {throw StoreSelectedInputs.issue("一次最多选择 12 个文件")}
            let copies=try await Task.detached {
                var result:[StoreSelectedInputs.Copy]=[]
                do {
                    for path in paths {
                        result.append(try StoreSelectedInputs.file(URL(fileURLWithPath:path),root:root,maxBytes:16*1024*1024,forceCopy:true))
                    }
                } catch {result.forEach{$0.release()};throw error}
                return result
            }.value
            defer {copies.forEach{$0.release()}}
            var request=args
            if method=="marketRun" {request["files"]=Dictionary(uniqueKeysWithValues:zip(keys,copies.map{$0.url.path}))}
            else {request["paths"]=copies.map{$0.url.path}}
            return try await bridge.call(method,request,timeout:timeout)
        case "notebookDatabaseImportBatch":
            guard let files=args["files"] as? [[String:Any]], !files.isEmpty, files.count<=200 else {
                return try await bridge.call(method,args,timeout:timeout)
            }
            return try await importStoreDatabaseBatch(bridge,args,files:files,root:root,timeout:timeout)
        case "literatureImport":
            return try await importStorePDFs(bridge,args,root:root,timeout:timeout)
        case "literatureAttachPDF":
            guard let path=args["path"] as? String,path.hasPrefix("/") else {
                return try await bridge.call(method,args,timeout:timeout)
            }
            let copied=try await Task.detached {
                try StoreSelectedInputs.file(URL(fileURLWithPath:path),root:root,maxBytes:StoreSelectedInputs.pdfBytes,durablePDF:true)
            }.value
            var request=args
            request["path"]=copied.url.path
            request["stagedSelected"]=true
            return try await bridge.call(method,request,timeout:timeout)
        case "notebookWorkbookPreview","notebookDatabaseImport","notebookAttach","notebookBatteryPreview","notebookBatteryRun","importReferenceStyleImage":
            guard let path=args["path"] as? String,path.hasPrefix("/") else {
                return try await bridge.call(method,args,timeout:timeout)
            }
            let limit=method=="importReferenceStyleImage" ? StoreSelectedInputs.imageBytes : StoreSelectedInputs.dataBytes
            let copied=try await Task.detached {
                try StoreSelectedInputs.file(URL(fileURLWithPath:path),root:root,maxBytes:limit)
            }.value
            defer { copied.release() }
            var request=args
            request["path"]=copied.url.path
            return try await bridge.call(method,request,timeout:timeout)
        default:
            return try await bridge.call(method,args,timeout:timeout)
        }
    }

    // The review keeps its original paths and indexes even when a file cannot
    // be captured, so other files can still commit and the failed row can retry.
    private func importStoreDatabaseBatch(_ bridge:CoreBridge,_ args:[String:Any],files:[[String:Any]],
                                          root:URL,timeout:TimeInterval?) async throws -> [String:Any] {
        let paths=files.map { $0.string("path") }
        let staged=await Task.detached {
            paths.map { path -> Result<StoreSelectedInputs.Copy,Error> in
                Result {
                    guard path.hasPrefix("/") else {throw StoreSelectedInputs.issue("请选择本机数据文件。")}
                    return try StoreSelectedInputs.file(URL(fileURLWithPath:path),root:root,maxBytes:StoreSelectedInputs.dataBytes)
                }
            }
        }.value
        var copies:[StoreSelectedInputs.Copy]=[], originalIndexes:[Int]=[]
        var requestFiles:[[String:Any]]=[], results:[[String:Any]]=[]
        defer { copies.forEach { $0.release() } }
        for (index,item) in files.enumerated() {
            switch staged[index] {
            case .success(let copy):
                copies.append(copy)
                originalIndexes.append(index)
                var request=item
                request["path"]=copy.url.path
                requestFiles.append(request)
            case .failure(let error):
                results.append(["index":index,"path":paths[index],"project_id":item.string("project_id",args.string("project_id")),
                                "status":"error","error":error.localizedDescription,"retryable":true])
            }
        }
        if !requestFiles.isEmpty {
            var request=args
            request["files"]=requestFiles
            let response=try await bridge.call("notebookDatabaseImportBatch",request,timeout:timeout)
            for var item in response.objects("results") {
                guard let captured=item["index"] as? Int, originalIndexes.indices.contains(captured),
                      item.string("path")==copies[captured].url.path else { continue }
                item["index"]=originalIndexes[captured]
                item["path"]=paths[originalIndexes[captured]]
                results.append(item)
            }
        }
        return ["results":results.sorted{$0.int("index")<$1.int("index")},
                "imported":results.filter{$0.string("status")=="imported"}.count,
                "reused":results.filter{$0.string("status")=="reused"}.count,
                "failed":results.filter{$0.string("status")=="error"}.count]
    }

    private func importStorePDFs(_ bridge:CoreBridge,_ args:[String:Any],root:URL,timeout:TimeInterval?) async throws -> [String:Any] {
        let folder=args.string("folder"), paths=args["paths"] as? [String] ?? []
        guard !folder.isEmpty || !paths.isEmpty,paths.count<=10000,
              (folder.isEmpty || folder.hasPrefix("/")),paths.allSatisfy({$0.hasPrefix("/")}) else {
            return try await bridge.call("literatureImport",args,timeout:timeout)
        }
        let captured=try await Task.detached {
            if !folder.isEmpty {return try StoreSelectedInputs.pdfFolder(URL(fileURLWithPath:folder),root:root)}
            var captured=StoreSelectedInputs.PDFs()
            var seen=Set<URL>()
            for path in paths {
                let url=URL(fileURLWithPath:path).standardizedFileURL
                guard seen.insert(url).inserted else {continue}
                do {
                    guard url.pathExtension.lowercased()=="pdf" else {throw StoreSelectedInputs.issue("请选择 PDF 文件。")}
                    let copy=try StoreSelectedInputs.file(url,root:root,maxBytes:StoreSelectedInputs.pdfBytes,durablePDF:true)
                    captured.files.append(.init(source:url,copy:copy))
                } catch {
                    if captured.warnings.count<200 {captured.warnings.append(url.lastPathComponent+" · "+error.localizedDescription)}
                }
            }
            return captured
        }.value
        guard !captured.files.isEmpty else {
            throw StoreSelectedInputs.issue(captured.warnings.first ?? "未能读取所选 PDF，请重新选择。")
        }
        // The journal retains these inputs if the app exits during indexing.
        // The server releases successful inputs and reclaims unclaimed copies.
        let inputs=captured.files.map { ["path":$0.copy.url.path,"sourceKey":$0.source.path,"sourceLabel":$0.source.lastPathComponent] }
        return try await bridge.call("literatureImport",["projectId":args.string("projectId"),"selectedInputs":inputs,
            "inputWarnings":captured.warnings],timeout:timeout)
    }

    func captureDataImport(_ urls:[URL], folder:Bool) async -> (files:[StoreSelectedInputs.Copy],warnings:[String]) {
        guard StoreConfiguration.enabled,let root=dataRoot else { return (urls.map{.init(url:$0)},[]) }
        return await Task.detached {
            var copies:[StoreSelectedInputs.Copy]=[], warnings:[String]=[]
            for url in urls {
                do {
                    let copy=try folder ? StoreSelectedInputs.dataFolder(url,root:root) :
                        StoreSelectedInputs.file(url,root:root,maxBytes:StoreSelectedInputs.dataBytes)
                    copies.append(copy)
                    warnings+=copy.warnings
                } catch { warnings.append(url.lastPathComponent+" · "+error.localizedDescription) }
            }
            return (copies,warnings)
        }.value
    }
}
