import AppKit

enum ImageClipboard {
    static let filenames = NSPasteboard.PasteboardType("NSFilenamesPboardType")
    static let types: [NSPasteboard.PasteboardType] = [.fileURL, .URL, .png, .tiff]

    // Finder can advertise a display name, a thumbnail and the actual file in
    // different representations of the same item. Never resolve a bare name.
    static func fileURLs(_ pasteboard:NSPasteboard)->[URL] {
        var results:[URL]=[], seen=Set<String>()
        func add(_ url:URL) {
            guard url.isFileURL, ["","localhost"].contains(url.host?.lowercased() ?? ""),
                  url.path.hasPrefix("/"),seen.insert(url.standardizedFileURL.path).inserted else{return}
            results.append(url)
        }
        for item in pasteboard.pasteboardItems ?? [] {
            if let value=item.string(forType:.fileURL) ?? item.string(forType:.URL) {
                if value.hasPrefix("/"),item.types.contains(.fileURL) {add(URL(fileURLWithPath:value))}
                else if let url=URL(string:value) {add(url)}
            }
        }
        if let paths=pasteboard.propertyList(forType:filenames) as? [String] {
            for path in paths where path.hasPrefix("/") {add(URL(fileURLWithPath:path))}
        }
        if results.isEmpty, pasteboard.types?.contains(.fileURL)==true {
            for url in pasteboard.readObjects(forClasses:[NSURL.self],options:[.urlReadingFileURLsOnly:true]) as? [URL] ?? [] {
                add(url)
            }
        }
        return results
    }
    static func hasAttachment(_ pasteboard:NSPasteboard)->Bool {!fileURLs(pasteboard).isEmpty || hasImage(pasteboard)}
    static var hasImage:Bool {hasImage(NSPasteboard.general)}
    static func hasImage(_ pasteboard:NSPasteboard)->Bool {pasteboard.canReadObject(forClasses:[NSImage.self],options:nil)}
    static func png(_ pasteboard:NSPasteboard = .general)->Data? {
        if let data=pasteboard.data(forType:.png){return data}
        guard let image=NSImage(pasteboard:pasteboard),let tiff=image.tiffRepresentation,let bitmap=NSBitmapImageRep(data:tiff) else{return nil}
        return bitmap.representation(using:.png,properties:[:])
    }
}

