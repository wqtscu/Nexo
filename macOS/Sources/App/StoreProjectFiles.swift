import Foundation
import Darwin

enum StoreProjectFiles {
    private static let extensions = Set(["csv","tsv","xlsx","nda","ndax","xy","xye","dat","txt","png","jpg","jpeg","tif","tiff","bmp","cif","instprm"])
    private static let privateName = #"(?:^(?:node_modules|private|keychains|user[._ -]?(?:inf|info)|institution[._ -]?credentials?|credentials?|secrets?|passwords?|tokens?|auth|model-keys)(?:[._ -]|$)|(?:^|[._ -])(?:api[._ -]?key|(?:openai|deepseek|anthropic|qwen|kimi)[._ -]?(?:key|token)|id_rsa|id_ed25519)(?:[._ -]|$))"#

    private static func error(_ message: String) -> NSError {
        NSError(domain:"NexoProjectFiles",code:1,userInfo:[NSLocalizedDescriptionKey:message])
    }

    static func isVisible(_ part: String) -> Bool {
        !part.isEmpty && !part.hasPrefix(".") && !part.contains("\\") &&
        !part.contains("\0") && part.range(of:privateName,options:[.regularExpression,.caseInsensitive]) == nil
    }

    private static func supported(_ name: String) -> Bool {
        let lower=name.lowercased()
        return lower.hasSuffix(".metadata.json") || extensions.contains((lower as NSString).pathExtension)
    }

    private static func bookmark(_ id: String, _ root: URL) throws -> URL {
        guard let uuid=UUID(uuidString:id) else {throw error("项目权限标识无效。")}
        return root.appendingPathComponent("project-bookmarks",isDirectory:true).appendingPathComponent(uuid.uuidString)
    }

    static func remember(_ directory: URL, root: URL, replacing: String? = nil) throws -> String {
        let id=replacing ?? UUID().uuidString
        let file=try bookmark(id,root)
        let data=try directory.bookmarkData(options:[.withSecurityScope,.securityScopeAllowOnlyReadAccess],
                                            includingResourceValuesForKeys:nil,relativeTo:nil)
        try FileManager.default.createDirectory(at:file.deletingLastPathComponent(),withIntermediateDirectories:true,
                                                attributes:[.posixPermissions:0o700])
        try data.write(to:file,options:.atomic)
        return id
    }

    static func forget(_ id: String, root: URL) throws {
        let file=try bookmark(id,root)
        if FileManager.default.fileExists(atPath:file.path) {try FileManager.default.removeItem(at:file)}
    }

    static func access<T>(_ id: String, root: URL, operation: (URL) throws -> T) throws -> T {
        var stale=false
        let directory:URL
        do {
            directory=try URL(resolvingBookmarkData:Data(contentsOf:bookmark(id,root)),
                options:[.withSecurityScope,.withoutUI,.withoutMounting],relativeTo:nil,bookmarkDataIsStale:&stale)
        } catch {throw Self.error("项目目录已移动或权限已失效，请重新授权。")}
        guard directory.startAccessingSecurityScopedResource() else {throw error("项目目录权限已失效，请重新授权。")}
        defer {directory.stopAccessingSecurityScopedResource()}
        guard (try? directory.resourceValues(forKeys:[.isDirectoryKey]).isDirectory)==true else {
            throw error("项目目录不可用，请重新授权。")
        }
        if stale { _ = try? remember(directory,root:root,replacing:id) }
        return try operation(directory)
    }

    static func list(_ directory: URL, query: String, offset: Int) throws -> [String:Any] {
        guard (0...100000).contains(offset),query.count<=120 else {throw error("检索参数无效。")}
        let manager=FileManager.default
        let keys:[URLResourceKey]=[.isDirectoryKey,.isSymbolicLinkKey,.isRegularFileKey]
        var queue:[(URL,String)]=[(directory,"")], index=0, visited=0, matched=0
        var files:[[String:String]]=[], warnings:[String]=[], limited=false
        while index<queue.count && visited<100000 {
            let (folder,relative)=queue[index];index+=1
            let entries:[URL]
            do {
                if try folder.resourceValues(forKeys:[.isSymbolicLinkKey]).isSymbolicLink == true {continue}
                entries=try manager.contentsOfDirectory(at:folder,includingPropertiesForKeys:keys)
            }
            catch {
                if relative.isEmpty {throw Self.error("无法读取项目目录，请重新授权。")}
                if warnings.count<10 {warnings.append("无法读取目录："+relative)}
                continue
            }
            for entry in entries.sorted(by:{$0.lastPathComponent<$1.lastPathComponent}) {
                if visited>=100000 {limited=true;break}
                visited+=1
                let name=entry.lastPathComponent
                guard isVisible(name), let attributes=try? entry.resourceValues(forKeys:Set(keys)),
                      attributes.isSymbolicLink != true else {continue}
                let rel=relative.isEmpty ? name : relative+"/"+name
                if attributes.isDirectory == true {
                    if rel.split(separator:"/").count<64 {queue.append((entry,rel))}
                    else {limited=true}
                } else if attributes.isRegularFile == true && supported(name) &&
                            (query.isEmpty || rel.lowercased().contains(query.lowercased())) {
                    if matched>=offset && files.count<120 {files.append(["path":rel,"name":name])}
                    matched+=1
                }
            }
        }
        limited = limited || index<queue.count
        let next=offset+files.count<matched ? offset+files.count : nil
        return ["files":files,"total":matched,"nextOffset":next.map{$0 as Any} ?? NSNull(),
                "truncated":limited || next != nil,"scanLimited":limited,"visited":visited,"warnings":warnings]
    }

    static func stage(_ relative: String, from directory: URL, root: URL) throws -> URL {
        try withFile(relative,from:directory) {input,before,name in
            let folder=root.appendingPathComponent("cache/store-project-files",isDirectory:true)
                .appendingPathComponent(UUID().uuidString,isDirectory:true)
            let output=folder.appendingPathComponent(name)
            try FileManager.default.createDirectory(at:folder,withIntermediateDirectories:true,attributes:[.posixPermissions:0o700])
            do {
                try copySnapshot(input,before,output)
                return output
            } catch {
                try? FileManager.default.removeItem(at:folder)
                throw error
            }
        }
    }

    static func check(_ relative:String,from directory:URL) throws {
        try withFile(relative,from:directory) {_,_,_ in}
    }

    private static func withFile<T>(_ relative:String,from directory:URL,
                                    _ operation:(FileHandle,stat,String)throws->T) throws -> T {
        let parts=relative.components(separatedBy:"/")
        guard relative.utf8.count<=4000,parts.count<=64,parts.allSatisfy(isVisible),
              let name=parts.last,supported(name) else {throw error("文件超出已授权的科研数据范围。")}
        let fd=open(directory.path,O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
        guard fd>=0 else {throw error("无法打开项目目录，请重新授权。")}
        defer {close(fd)}
        return try readRelativeFile(fd,parts[...],maxBytes:100*1024*1024) {input,info in try operation(input,info,name)}
    }

    static func readRelativeFile<T>(_ parent:Int32,_ parts:ArraySlice<String>,maxBytes:Int,
                                    _ operation:(FileHandle,stat)throws->T) throws -> T {
        guard let part=parts.first else {throw error("文件路径无效。")}
        if parts.count>1 {
            let fd=openat(parent,part,O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
            guard fd>=0 else {throw error("无法读取项目子目录。")}
            defer {close(fd)}
            return try readRelativeFile(fd,parts.dropFirst(),maxBytes:maxBytes,operation)
        }
        let fd=openat(parent,part,O_RDONLY | O_NONBLOCK | O_NOFOLLOW | O_CLOEXEC)
        return try readOpenFile(fd,maxBytes:maxBytes,operation)
    }

    static func readOpenFile<T>(_ fd:Int32,maxBytes:Int,_ operation:(FileHandle,stat)throws->T) throws -> T {
        if fd<0 && errno==ENOENT {throw CocoaError(.fileReadNoSuchFile)}
        guard fd>=0 else {throw error("无法读取所选文件，请检查访问权限并选择原文件。")}
        let input=FileHandle(fileDescriptor:fd,closeOnDealloc:true)
        defer {try? input.close()}
        var before=stat()
        guard fstat(fd,&before)==0,before.st_mode & S_IFMT == S_IFREG,before.st_size<=maxBytes
        else {throw error("请选择不超过 \(maxBytes/1024/1024) MB 的普通文件。")}
        return try operation(input,before)
    }

    static func copySnapshot(_ input:FileHandle,_ before:stat,_ output:URL) throws {
        let expected=Stamp(before)
        guard FileManager.default.createFile(atPath:output.path,contents:nil,attributes:[.posixPermissions:0o600])
        else {throw error("无法创建只读来源副本。")}
        let target=try FileHandle(forWritingTo:output)
        defer {try? target.close()}
        var length=0
        while let data=try input.read(upToCount:1024*1024),!data.isEmpty {
            length+=data.count
            guard length<=before.st_size else {throw error("项目文件正在变化，请稍后重试。")}
            try target.write(contentsOf:data)
        }
        var after=stat()
        guard fstat(input.fileDescriptor,&after)==0,length==expected.size,Stamp(after)==expected
        else {throw error("项目文件正在变化，请稍后重试。")}
    }

    private struct Stamp: Equatable {
        let size:Int64
        let modifiedSeconds:Int
        let modifiedNanoseconds:Int
        let changedSeconds:Int
        let changedNanoseconds:Int

        init(_ info:stat) {
            size=info.st_size
            modifiedSeconds=info.st_mtimespec.tv_sec
            modifiedNanoseconds=info.st_mtimespec.tv_nsec
            changedSeconds=info.st_ctimespec.tv_sec
            changedNanoseconds=info.st_ctimespec.tv_nsec
        }
    }
}
