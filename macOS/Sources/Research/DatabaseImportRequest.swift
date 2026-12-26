import Foundation
import CryptoKit

final class DatabaseImportRequest: Identifiable {
    let id = UUID()
    let projectID: String
    let urls: [URL]
    let folders:[String:[String:String]]
    let folderDisplayNames:[String:String]
    let skipped:[StoreSelectedInputs.SkippedFile]
    private let copies:[StoreSelectedInputs.Copy]
    init(projectID:String, urls:[URL], folders:[String:[String:String]]=[:], copies:[StoreSelectedInputs.Copy]=[], folderDisplayNames:[String:String]=[:], skippedFolders:[StoreSelectedInputs.SkippedFile]=[]) {
        self.projectID=projectID; self.urls=urls; self.folders=folders; self.copies=copies; self.folderDisplayNames=folderDisplayNames; self.skipped=skippedFolders
    }
    deinit { copies.forEach { $0.release() } }

    static func prepare(project:String, selection:[URL], storeRoot:URL?) async throws -> DatabaseImportRequest {
        try await Task.detached {
            var files:[URL]=[], folders:[String:[String:String]]=[:], copies:[StoreSelectedInputs.Copy]=[]
            var folderDisplayNames:[String:String]=[:]
            var skippedFolders:[StoreSelectedInputs.SkippedFile]=[]
            do {
                for url in selection {
                    let access=url.startAccessingSecurityScopedResource()
                    defer {if access {url.stopAccessingSecurityScopedResource()}}
                    guard try url.resourceValues(forKeys:[.isDirectoryKey]).isDirectory == true else { files.append(url);continue }
                    let display=DatabaseImportPlan.sourceLabel(for:url,among:selection)
                    let members:[(URL,String)]
                    if let storeRoot {
                        let copy=try StoreSelectedInputs.dataFolder(url,root:storeRoot,databaseOnly:true)
                        copies.append(copy)
                        for skipped in copy.skipped {
                            // The scanner prefixes a skipped member with its original root name.
                            let relative=skipped.path.dropFirst(url.lastPathComponent.count)
                            skippedFolders.append(.init(path:display+relative,reason:skipped.reason))
                        }
                        members=copy.memberPaths.sorted { $0.localizedStandardCompare($1) == .orderedAscending }
                            .map { (copy.url.appendingPathComponent($0),$0) }
                    } else {
                        members=try StoreSelectedInputs.databaseFolderFiles(url)
                    }
                    if members.isEmpty {
                        if storeRoot == nil || copies.last?.skipped.isEmpty == true {
                            skippedFolders.append(.init(path:display,reason:"所选文件夹中没有可导入的文件。"))
                        }
                        continue
                    }
                    let key=SHA256.hash(data:Data(url.standardizedFileURL.path.utf8)).map{String(format:"%02x",$0)}.joined()
                    folderDisplayNames[key]=display
                    for (file,relative) in members {
                        files.append(file)
                        folders[file.standardizedFileURL.path]=["key":key,"name":url.lastPathComponent,"relative":relative]
                    }
                }
                return DatabaseImportRequest(projectID:project,urls:files,folders:folders,copies:copies,folderDisplayNames:folderDisplayNames,skippedFolders:skippedFolders)
            } catch {copies.forEach{$0.release()};throw error}
        }.value
    }
}
