import Foundation
import Darwin

// A file selected through Powerbox is readable by the app. The already-running
// core only receives paths in its container, with the original basename intact.
enum StoreSelectedInputs {
    static let dataBytes = 100 * 1024 * 1024
    static let imageBytes = 12 * 1024 * 1024
    static let pdfBytes = 128 * 1024 * 1024
    static let risBytes = 32 * 1024 * 1024
    private static let dataExtensions = Set("csv tsv xlsx nda ndax xy xye dat txt png jpg jpeg tif tiff bmp".split(separator:" ").map(String.init))
    private static let databaseExtensions:Set<String>=["csv","tsv","txt","dat","xlsx","nda","ndax"]
    private static let packageExtensions = Set(["app","bundle","framework","photolibrary","photoslibrary"])

    struct SkippedFile: Sendable {
        let path:String
        let reason:String
    }

    struct Copy: Sendable {
        var url: URL
        var directory: URL?
        var memberPaths:[String] = []
        var skipped:[SkippedFile] = []
        var warnings:[String] { skipped.map { $0.path+" · "+$0.reason } }

        func release() {
            if let directory { try? FileManager.default.removeItem(at:directory) }
        }
    }

    static func file(_ url:URL, root:URL, maxBytes:Int, durablePDF:Bool = false, forceCopy:Bool = false) throws -> Copy {
        let manager=FileManager.default
        guard url.isFileURL else {throw issue("请选择本机文件。")}
        let original=url.standardizedFileURL
        let resolved=original.resolvingSymlinksInPath()
        if !forceCopy && !durablePDF && resolved.path.hasPrefix(root.resolvingSymlinksInPath().path+"/"),
           original.path==resolved.path {
            return Copy(url:original)
        }
        let scoped=url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        let folder=try createFolder(root:root, durablePDF:durablePDF)
        let copy=folder.appendingPathComponent(original.lastPathComponent)
        do {
            let fd=open(original.path,O_RDONLY | O_NONBLOCK | O_NOFOLLOW | O_CLOEXEC)
            try StoreProjectFiles.readOpenFile(fd,maxBytes:maxBytes) {input,stat in
                try StoreProjectFiles.copySnapshot(input,stat,copy)
            }
            return Copy(url:copy,directory:folder)
        } catch {
            try? manager.removeItem(at:folder)
            throw error
        }
    }

    // Preserve relative paths and optional CSV sidecars for the normal core
    // import planner. Every input is reopened relative to the granted folder.
    static func dataFolder(_ url:URL, root:URL, databaseOnly:Bool=false) throws -> Copy {
        let scoped=url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        let folder=try createFolder(root:root, durablePDF:false)
        let copy=folder.appendingPathComponent(url.lastPathComponent,isDirectory:true)
        var members:[String]=[], skipped:[SkippedFile]=[]
        do {
            try FileManager.default.createDirectory(at:copy,withIntermediateDirectories:false)
            let formats=databaseOnly ? databaseExtensions : dataExtensions
            try enumerate(url, maxFiles:200, maxEntries:20000, allowEmpty:databaseOnly, include:{ formats.contains($0.pathExtension.lowercased()) }) {file,parts,fd in
                let output=parts.reduce(copy){$0.appendingPathComponent($1)}
                try FileManager.default.createDirectory(at:output.deletingLastPathComponent(),withIntermediateDirectories:true)
                do {
                    try StoreProjectFiles.readRelativeFile(fd,parts[...],maxBytes:dataBytes) {input,stat in
                        try StoreProjectFiles.copySnapshot(input,stat,output)
                    }
                } catch {
                    try? FileManager.default.removeItem(at:output)
                    skipped.append(SkippedFile(path:([url.lastPathComponent]+parts).joined(separator:"/"),reason:error.localizedDescription))
                    return
                }
                if databaseOnly { members.append(parts.joined(separator:"/")) }
                if ["csv","tsv"].contains(file.pathExtension.lowercased()) {
                    let sidecar=output.deletingPathExtension().appendingPathExtension("metadata.json")
                    var names=parts
                    names[names.count-1]=sidecar.lastPathComponent
                    do {
                        try StoreProjectFiles.readRelativeFile(fd,names[...],maxBytes:dataBytes) {input,stat in
                            try StoreProjectFiles.copySnapshot(input,stat,sidecar)
                        }
                    } catch {
                        try? FileManager.default.removeItem(at:sidecar)
                    }
                }
            }
            return Copy(url:copy,directory:folder,memberPaths:members,skipped:skipped)
        } catch {
            try? FileManager.default.removeItem(at:folder)
            throw error
        }
    }

    struct PDFs: Sendable {
        var files:[PDF] = []
        var warnings:[String] = []
    }
    struct PDF: Sendable {
        var source:URL
        var copy:Copy
    }

    static func pdfFolder(_ url:URL, root:URL) throws -> PDFs {
        let scoped=url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        var result=PDFs()
        do {
            try enumerate(url,maxFiles:10000, maxEntries:nil,include:{ $0.pathExtension.lowercased()=="pdf" }) {source,parts,fd in
                let folder=try createFolder(root:root,durablePDF:true)
                let copy=Copy(url:folder.appendingPathComponent(source.lastPathComponent),directory:folder)
                do {
                    try StoreProjectFiles.readRelativeFile(fd,parts[...],maxBytes:pdfBytes) {input,stat in
                        try StoreProjectFiles.copySnapshot(input,stat,copy.url)
                    }
                    result.files.append(PDF(source:source,copy:copy))
                } catch {
                    copy.release()
                    if result.warnings.count<200 { result.warnings.append(source.lastPathComponent+" · "+error.localizedDescription) }
                }
            }
            return result
        } catch {
            result.files.forEach{$0.copy.release()}
            throw error
        }
    }

    static func databaseFolderFiles(_ url:URL) throws -> [(URL,String)] {
        var result:[(URL,String)]=[]
        try enumerate(url,maxFiles:200,maxEntries:20000,allowEmpty:true,include:{databaseExtensions.contains($0.pathExtension.lowercased())}) { file,parts,_ in
            result.append((file,parts.joined(separator:"/")))
        }
        return result.sorted { $0.1.localizedStandardCompare($1.1) == .orderedAscending }
    }

    private static func enumerate(_ url:URL,maxFiles:Int,maxEntries:Int?,allowEmpty:Bool=false,include:(URL)->Bool,
                                  copy:(URL,[String],Int32)throws->Void) throws {
        let root=url.standardizedFileURL
        let fd=open(root.path,O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
        guard fd>=0 else {throw issue("无法读取所选文件夹，请检查访问权限或重新选择。")}
        defer {close(fd)}
        let keys:Set<URLResourceKey>=[.isRegularFileKey,.isSymbolicLinkKey,.isDirectoryKey]
        var scanIssue:Error?
        guard let scanner=FileManager.default.enumerator(at:root,includingPropertiesForKeys:Array(keys),
            options:[.skipsHiddenFiles,.skipsPackageDescendants],errorHandler:{_,error in scanIssue=error;return false})
        else {throw issue("无法浏览所选文件夹。")}
        let prefix=root.path.hasSuffix("/") ? root.path : root.path+"/"
        var files=0, entries=0
        for case let item as URL in scanner {
            entries+=1
            if let maxEntries,entries>maxEntries {throw issue("文件夹内容过多，请选择范围更小的子文件夹。")}
            guard item.path.hasPrefix(prefix) else { continue }
            let parts=item.path.dropFirst(prefix.count).split(separator:"/").map(String.init)
            let info=try item.resourceValues(forKeys:keys)
            if !parts.allSatisfy(StoreProjectFiles.isVisible) ||
                info.isSymbolicLink == true || (info.isDirectory == true && packageExtensions.contains(item.pathExtension.lowercased())) {
                scanner.skipDescendants()
                continue
            }
            guard info.isRegularFile == true, include(item), !parts.isEmpty else {continue}
            files+=1
            guard files<=maxFiles else {throw issue("每批最多导入 \(maxFiles) 个文件，请分批选择。")}
            try copy(item,parts,fd)
        }
        if let scanIssue {throw scanIssue}
        guard allowEmpty || files>0 else {throw issue("所选文件夹中没有可导入的文件。")}
    }

    private static func createFolder(root:URL,durablePDF:Bool) throws -> URL {
        let folder=root.appendingPathComponent(durablePDF ? "literature/staged-inputs" : "cache/selected-inputs",isDirectory:true)
            .appendingPathComponent(UUID().uuidString,isDirectory:true)
        try FileManager.default.createDirectory(at:folder,withIntermediateDirectories:true,attributes:[.posixPermissions:0o700])
        return folder
    }

    static func issue(_ message:String) -> NSError {
        NSError(domain:"NexoSelectedInput",code:1,userInfo:[NSLocalizedDescriptionKey:message])
    }
}
