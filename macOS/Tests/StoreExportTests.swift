import Foundation

@main struct StoreExportTests {
    static func main() throws {
        let root=URL(fileURLWithPath:CommandLine.arguments[1],isDirectory:true).resolvingSymlinksInPath()
        let fm=FileManager.default
        let destination=root.appendingPathComponent("selected",isDirectory:true)
        try fm.createDirectory(at:destination,withIntermediateDirectories:true)
        let scratch=root.appendingPathComponent("cache/store-exports/job-synthetic",isDirectory:true)
        func bundle(_ name:String, contents:String, parent:URL) throws -> URL {
            let directory=parent.appendingPathComponent(name,isDirectory:true)
            try fm.createDirectory(at:directory,withIntermediateDirectories:true)
            try contents.write(to:directory.appendingPathComponent("evidence.txt"),atomically:true,encoding:.utf8)
            return directory
        }
        func expect(_ text:String,_ effect:()throws -> String) throws {
            let failure:Error
            do {_=try effect();throw TestFailure.unexpectedSuccess}
            catch {failure=error}
            guard failure.localizedDescription.contains(text) else{throw failure}
        }
        let modern=try bundle("Nexo-figures-test",contents:"figure",parent:scratch)
        let published=try StoreExport.deliver(staged:modern.path,root:root,to:destination)
        let opened=URL(fileURLWithPath:published,isDirectory:true).appendingPathComponent("evidence.txt")
        let first=try String(contentsOf:opened,encoding:.utf8)
        precondition(first=="figure")
        try "new attempt".write(to:modern.appendingPathComponent("evidence.txt"),atomically:true,encoding:.utf8)
        try expect("已有同名") {try StoreExport.deliver(staged:modern.path,root:root,to:destination)}
        let afterCollision=try String(contentsOf:opened,encoding:.utf8)
        precondition(afterCollision=="figure")

        let legacy=try bundle("VoltFigure-legacy",contents:"legacy",parent:scratch)
        _=try StoreExport.deliver(staged:legacy.path,root:root,to:destination)
        let untrusted=try bundle("Nexo-figures-outside",contents:"do not publish",parent:root)
        try expect("不在受管目录") {try StoreExport.deliver(staged:untrusted.path,root:root,to:destination)}
        let withLink=try bundle("Nexo-figures-symlink",contents:"figure",parent:scratch)
        try fm.createSymbolicLink(at:withLink.appendingPathComponent("external"),withDestinationURL:untrusted)
        try expect("导出中含链接") {try StoreExport.deliver(staged:withLink.path,root:root,to:destination)}

        let id=UUID()
        let work=root.appendingPathComponent("research-workbench/exports",isDirectory:true)
        let structuredName="structured-"+id.uuidString.lowercased()
        let structured=try bundle(structuredName,contents:"exact scientific evidence",parent:work)
        let delivered=try StoreExport.deliverFeaturePackage(staged:structured.path,root:root,to:destination)
        precondition(!fm.fileExists(atPath:structured.path))
        let deliveredFile=URL(fileURLWithPath:delivered,isDirectory:true).appendingPathComponent("evidence.txt")
        let publishedEvidence=try String(contentsOf:deliveredFile,encoding:.utf8)
        precondition(publishedEvidence=="exact scientific evidence")
        _=try bundle(structuredName,contents:"attempted replacement",parent:work)
        try expect("已有同名") {try StoreExport.deliverFeaturePackage(staged:structured.path,root:root,to:destination)}
        precondition(!fm.fileExists(atPath:structured.path))
        let preservedEvidence=try String(contentsOf:deliveredFile,encoding:.utf8)
        precondition(preservedEvidence=="exact scientific evidence")
        let installed=try fm.contentsOfDirectory(atPath:destination.path)
        precondition(installed.count==3 && installed.allSatisfy{!$0.hasPrefix(".")})
        print("PASS figure delivery, legacy compatibility, no overwrite, staging boundaries and feature package cleanup")
    }

    private enum TestFailure:Error {case unexpectedSuccess}
}
