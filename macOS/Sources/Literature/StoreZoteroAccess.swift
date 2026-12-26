import CryptoKit
import Darwin
import Foundation

// Only the native process uses the user-selected directory. Node and Python
// receive a private, disposable copy; they never need the original grant.
enum StoreZoteroAccess {
    struct Capture: Sendable {
        let directory: URL
        let source: URL
        let namespace: String
        let grant: URL
    }
    struct Attachment: Sendable {
        let ref: String
        let parts: [String]
    }
    struct StagedPDF: Sendable {
        let ref: String
        let path: String
    }

    private struct Stamp: Equatable {
        let device: dev_t
        let inode: ino_t
        let size: off_t
        let modifiedSeconds: Int
        let modifiedNanos: Int
        let changedSeconds: Int
        let changedNanos: Int

        init(_ info: stat) throws {
            guard info.st_mode & S_IFMT == S_IFREG, info.st_size <= 512 * 1024 * 1024 else {
                throw issue("Zotero 数据库或日志不是普通文件，或超过 512 MB。")
            }
            device=info.st_dev;inode=info.st_ino;size=info.st_size
            modifiedSeconds=info.st_mtimespec.tv_sec;modifiedNanos=info.st_mtimespec.tv_nsec
            changedSeconds=info.st_ctimespec.tv_sec;changedNanos=info.st_ctimespec.tv_nsec
        }
    }

    private static func issue(_ message: String) -> NSError {
        NSError(domain:"NexoZotero",code:1,userInfo:[NSLocalizedDescriptionKey:message])
    }

    private static func bookmarkPath(_ root: URL) -> URL {
        root.appendingPathComponent("zotero-readonly.bookmark")
    }

    static func hasBookmark(root: URL) -> Bool {
        FileManager.default.fileExists(atPath:bookmarkPath(root).path)
    }

    static func forget(root: URL) throws {
        if hasBookmark(root:root) {try FileManager.default.removeItem(at:bookmarkPath(root))}
    }

    static func sourceNamespace(_ url: URL) -> String {
        let hash=SHA256.hash(data:Data(url.standardizedFileURL.path.utf8))
        return hash.prefix(10).map {String(format:"%02x",$0)}.joined()
    }

    static func capture(root: URL, selected: URL?, remember: Bool) throws -> Capture {
        let directory: URL
        var stale=false
        if let selected {directory=selected}
        else {
            let bookmark=try Data(contentsOf:bookmarkPath(root))
            directory=try URL(resolvingBookmarkData:bookmark,options:[.withSecurityScope,.withoutUI,.withoutMounting],
                              relativeTo:nil,bookmarkDataIsStale:&stale)
        }
        let scoped=directory.startAccessingSecurityScopedResource()
        defer {if scoped {directory.stopAccessingSecurityScopedResource()}}
        // The open panel can already grant a newly selected URL to this process.
        if selected == nil && !scoped {throw issue("保存的只读权限已失效，请重新选择 Zotero 数据目录。")}
        let capture=try copyDatabase(from:directory,to:root.appendingPathComponent("cache/store-zotero",isDirectory:true))
        do {
            if remember || stale {
                let bookmark=try directory.bookmarkData(options:[.withSecurityScope,.securityScopeAllowOnlyReadAccess],
                                                        includingResourceValuesForKeys:nil,relativeTo:nil)
                try bookmark.write(to:bookmarkPath(root),options:.atomic)
            }
            return capture
        } catch {
            try? FileManager.default.removeItem(at:capture.directory)
            throw error
        }
    }

    private static func stamp(_ parent: Int32, _ name: String) throws -> Stamp? {
        var info=stat()
        if fstatat(parent,name,&info,AT_SYMLINK_NOFOLLOW) == 0 {return try Stamp(info)}
        if errno == ENOENT {return nil}
        throw issue("无法读取所选目录中的 Zotero 文件。")
    }

    private static func copyFile(_ parent: Int32, _ name: String, stamp: Stamp, to target: URL) throws {
        let fd=openat(parent,name,O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC)
        guard fd >= 0 else {throw issue("无法以只读方式打开 Zotero 文件。")}
        let input=FileHandle(fileDescriptor:fd,closeOnDealloc:true)
        defer {try? input.close()}
        var info=stat()
        guard fstat(fd,&info)==0,try Stamp(info)==stamp else {throw issue("Zotero 文件正在变更，请关闭 Zotero 后重试。")}
        guard FileManager.default.createFile(atPath:target.path,contents:nil,attributes:[.posixPermissions:0o600])
        else {throw issue("无法创建本地快照。")}
        let output=try FileHandle(forWritingTo:target)
        defer {try? output.close()}
        var bytes=0
        while let data=try input.read(upToCount:1024*1024),!data.isEmpty {
            bytes+=data.count
            guard bytes <= stamp.size else {throw issue("Zotero 文件正在变更，请关闭 Zotero 后重试。")}
            try output.write(contentsOf:data)
        }
        guard bytes==stamp.size,fstat(fd,&info)==0,try Stamp(info)==stamp else {
            throw issue("Zotero 文件正在变更，请关闭 Zotero 后重试。")
        }
    }

    static func copyDatabase(from directory: URL, to cache: URL) throws -> Capture {
        let parent=open(directory.path,O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
        guard parent >= 0 else {throw issue("无法读取所选的 Zotero 数据目录。")}
        defer {close(parent)}
        let database="zotero.sqlite", wal=database+"-wal", journal=database+"-journal"
        guard let before=try stamp(parent,database) else {throw issue("所选目录不含 zotero.sqlite。")}
        let walBefore=try stamp(parent,wal)
        guard try stamp(parent,journal)==nil else {throw issue("Zotero 数据库正在回滚，请关闭 Zotero 后重试。")}
        let folder=cache.appendingPathComponent(UUID().uuidString,isDirectory:true)
        try FileManager.default.createDirectory(at:folder,withIntermediateDirectories:true,attributes:[.posixPermissions:0o700])
        do {
            let source=folder.appendingPathComponent(database)
            try copyFile(parent,database,stamp:before,to:source)
            if let walBefore {try copyFile(parent,wal,stamp:walBefore,to:folder.appendingPathComponent(wal))}
            guard try stamp(parent,database)==before,try stamp(parent,wal)==walBefore,try stamp(parent,journal)==nil
            else {throw issue("Zotero 文件正在变更，请关闭 Zotero 后重试。")}
            return Capture(directory:folder,source:source,namespace:sourceNamespace(directory),grant:directory)
        } catch {
            try? FileManager.default.removeItem(at:folder)
            throw error
        }
    }

    static func stageAttachments(_ attachments: [Attachment], from grant: URL, root: URL,
                                 zotero: Bool = true) throws -> [StagedPDF] {
        guard attachments.count <= 100 else {throw issue("单次最多导入 100 份 PDF。")}
        if attachments.isEmpty {return []}
        let scoped=grant.startAccessingSecurityScopedResource()
        defer {if scoped {grant.stopAccessingSecurityScopedResource()}}
        let original=open(grant.path,O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
        guard original >= 0 else {throw issue("无法读取所选附件目录，请重新选择。")}
        defer {close(original)}
        let target=root.appendingPathComponent("literature/staged-zotero",isDirectory:true)
            .appendingPathComponent(UUID().uuidString,isDirectory:true)
        try FileManager.default.createDirectory(at:target,withIntermediateDirectories:true,attributes:[.posixPermissions:0o700])
        var result:[StagedPDF]=[], total:off_t=0
        for attachment in attachments {
            let parts=attachment.parts
            guard attachment.ref.range(of:"^[0-9a-f]{64}$",options:.regularExpression) != nil,
                  parts.count <= 20,
                  parts.allSatisfy({!$0.isEmpty && $0 != "." && $0 != ".." && !$0.contains("/") && !$0.contains("\0")}),
                  let name=parts.last,name.lowercased().hasSuffix(".pdf") else {continue}
            if zotero {
                guard parts.count >= 3,parts.first=="storage",
                      parts[1].range(of:"^[A-Za-z0-9]{8}$",options:.regularExpression) != nil else {continue}
            }
            let output=target.appendingPathComponent(attachment.ref+".pdf")
            do {
                try withDirectory(original, parts:parts.dropLast()) {parent in
                    guard let before=try stamp(parent,name),before.size<=128*1024*1024,
                          total+before.size<=1024*1024*1024 else {return}
                    try copyFile(parent,name,stamp:before,to:output)
                    result.append(StagedPDF(ref:attachment.ref,path:output.path));total+=before.size
                }
            } catch {try? FileManager.default.removeItem(at:output)}
        }
        if result.isEmpty {try? FileManager.default.removeItem(at:target)}
        return result
    }

    private static func withDirectory(_ parent: Int32, parts: ArraySlice<String>, read: (Int32)throws->Void) throws {
        guard let first=parts.first else {try read(parent);return}
        let child=openat(parent,first,O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
        guard child >= 0 else {throw issue("无法读取附件子目录。")}
        defer {close(child)}
        try withDirectory(child,parts:parts.dropFirst(),read:read)
    }
}
