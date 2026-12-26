import Foundation
import Darwin

enum StoreExport {
    static func deliver(staged: String, root: URL, to destination: URL) throws -> String {
        let file = URL(fileURLWithPath:staged).standardizedFileURL
        let cache = root.appendingPathComponent("cache/store-exports",isDirectory:true).resolvingSymlinksInPath()
        let job = file.deletingLastPathComponent()
        guard job.deletingLastPathComponent().path == cache.path,
              job.lastPathComponent.hasPrefix("job-"),
              ["Nexo-figures-","VoltFigure-"].contains(where:{file.lastPathComponent.hasPrefix($0)}) else {
            throw issue("导出临时文件不在受管目录。")
        }
        try verifyDirectory(file)
        return try publish(file, name:file.lastPathComponent, to:destination)
    }

    // This namespace is written by the structured notebook exporter. A package
    // made for this transfer is disposable regardless of the destination result.
    static func deliverFeaturePackage(staged: String, root: URL, to destination: URL) throws -> String {
        let file = URL(fileURLWithPath:staged).standardizedFileURL
        let exports = root.appendingPathComponent("research-workbench/exports",isDirectory:true).resolvingSymlinksInPath()
        let name = file.lastPathComponent
        guard file.deletingLastPathComponent().path == exports.path,
              name.hasPrefix("structured-"),
              let id = UUID(uuidString:String(name.dropFirst("structured-".count))) else {
            throw issue("实验特征包不在受管目录。")
        }
        try verifyDirectory(file)
        defer {try? FileManager.default.removeItem(at:file)}
        return try publish(file,name:"Nexo-features-"+id.uuidString.lowercased(),to:destination)
    }

    private static func verifyDirectory(_ file: URL) throws {
        guard file.resolvingSymlinksInPath().path == file.path,
              try file.resourceValues(forKeys:[.isDirectoryKey]).isDirectory == true else {
            throw issue("无法读取受管导出目录。")
        }
    }

    private static func publish(_ file: URL, name: String, to destination: URL) throws -> String {
        guard let entries = FileManager.default.enumerator(at:file,includingPropertiesForKeys:[.isSymbolicLinkKey])
        else {throw issue("无法读取导出文件。")}
        for case let entry as URL in entries {
            if try entry.resourceValues(forKeys:[.isSymbolicLinkKey]).isSymbolicLink == true {
                throw issue("导出中含链接，未写入所选位置。")
            }
        }
        let scoped=destination.startAccessingSecurityScopedResource()
        defer {if scoped{destination.stopAccessingSecurityScopedResource()}}
        let selectedPath=destination.resolvingSymlinksInPath().path
        guard selectedPath != file.path, !selectedPath.hasPrefix(file.path+"/") else {
            throw issue("请选择导出包之外的文件夹。")
        }
        let target=destination.appendingPathComponent(name,isDirectory:true)
        let temporary=destination.appendingPathComponent(".nexo-export-"+UUID().uuidString,isDirectory:true)
        defer {try? FileManager.default.removeItem(at:temporary)}
        try FileManager.default.copyItem(at:file,to:temporary)
        guard renamex_np(temporary.path,target.path,UInt32(RENAME_EXCL))==0 else {
            let code=errno
            if code==EEXIST {throw issue("所选位置已有同名导出目录。")}
            throw NSError(domain:NSPOSIXErrorDomain,code:Int(code))
        }
        return target.path
    }
    private static func issue(_ text:String)->NSError {
        NSError(domain:"NexoExport",code:1,userInfo:[NSLocalizedDescriptionKey:text])
    }
}
