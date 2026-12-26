import AppKit
import SwiftUI

#if NAVIGATION_ICON_ISOLATED_TEST
// The isolated glyph renderer uses the default Chinese labels, with no app services.
func L(_ value: String) -> String { value }
#endif

@main struct ResearchNavigationIconTests {
    @MainActor static func main() throws {
        _ = NSApplication.shared
        NSApp.setActivationPolicy(.prohibited)
        let root = URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
        let version = ProcessInfo.processInfo.environment["VOLT_ICON_TEST_VERSION"] ?? "0.53.0"
        let out = root.appendingPathComponent("outputs/v\(version)/navigation-icons")
        try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
        var checks = [String]()
        func check(_ result: Bool, _ title: String) throws {
            guard result else { throw NSError(domain: "NavigationIcons", code: 1, userInfo: [NSLocalizedDescriptionKey: title]) }
            checks.append(title); print("PASS \(title)")
        }
        func settle(_ host: NSView) {
            for _ in 0..<6 { RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.02)); host.layoutSubtreeIfNeeded() }
        }
        func render<V: View>(_ view: V, name: String, width: CGFloat, height: CGFloat, dark: Bool, scale: CGFloat = 2) throws {
            let appearance = NSAppearance(named: dark ? .darkAqua : .aqua)!
            NSApp.appearance = appearance
            let host = NSHostingView(rootView: view.frame(width: width, height: height).environment(\.colorScheme, dark ? .dark : .light))
            host.appearance = appearance; host.frame = NSRect(x: 0, y: 0, width: width, height: height)
            let window = NSWindow(contentRect: host.frame, styleMask: .borderless, backing: .buffered, defer: false)
            window.isReleasedWhenClosed = false; window.appearance = appearance; window.contentView = host
            settle(host)
            try check(host.fittingSize.width <= width + 0.5 && host.fittingSize.height <= height + 0.5, "\(name) has no layout growth")
            let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(width * scale), pixelsHigh: Int(height * scale), bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
            bitmap.size = NSSize(width: width, height: height)
            host.cacheDisplay(in: host.bounds, to: bitmap)
            try bitmap.representation(using: .png, properties: [:])!.write(to: out.appendingPathComponent("\(name).png"))
            window.contentView = nil
        }
        for destination in ResearchNavigationDestination.allCases {
            for size: CGFloat in [16, 20, 24] {
                let rect = CGRect(x: 0, y: 0, width: size, height: size)
                let bounds = ResearchNavigationGlyph(destination: destination).path(in: rect).boundingRect
                let strokeMargin = size * 1.65 / 48
                try check(rect.insetBy(dx: strokeMargin, dy: strokeMargin).contains(bounds), "\(destination.rawValue) \(Int(size))pt strokes stay inside canvas")
            }
            let host = NSHostingView(rootView: ResearchNavigationButton(destination: destination) {})
            settle(host)
            try check(host.fittingSize == NSSize(width: 40, height: 40), "\(destination.rawValue) has full 40pt button target")
        }
        try check(ResearchNavigationDestination.notebook.title == "实验记录" && ResearchNavigationDestination.database.title == "研究数据库", "destination labels retain their exact meaning")
        for dark in [false, true] {
            let scheme = dark ? "dark" : "light"
            for selected in [false, true] {
                let state = selected ? "selected" : "idle"
                let rail = VStack(spacing: 12) {
                    SmallButton(icon: "house.fill", title: "聊天") {}.frame(width: 40, height: 40)
                    SmallButton(icon: "books.vertical", title: "文献库") {}.frame(width: 40, height: 40)
                    ResearchNavigationButton(destination: .notebook, selected: selected) {}
                    ResearchNavigationButton(destination: .database, selected: selected) {}
                    SmallButton(icon: "gearshape", title: "设置") {}.frame(width: 40, height: 40)
                }.padding(.vertical, 10).frame(width: 52).background(Ink.chrome)
                try render(rail, name: "rail-\(scheme)-\(state)-2x", width: 52, height: 268, dark: dark)
                try render(rail, name: "rail-\(scheme)-\(state)-1x", width: 52, height: 268, dark: dark, scale: 1)
            }
            let comparison = HStack(spacing: 30) {
                VStack(spacing: 16) {
                    Text("原图标").font(.system(size: 12, weight: .medium)).foregroundStyle(Ink.muted)
                    SmallButton(icon: "book.closed", title: "实验记录") {}.frame(width: 40, height: 40)
                    SmallButton(icon: "externaldrive", title: "研究数据库", selected: true) {}.frame(width: 40, height: 40)
                }
                VStack(spacing: 16) {
                    Text("新图标").font(.system(size: 12, weight: .medium)).foregroundStyle(Ink.muted)
                    ResearchNavigationButton(destination: .notebook) {}
                    ResearchNavigationButton(destination: .database, selected: true) {}
                }
                VStack(alignment: .leading, spacing: 24) {
                    Text("记录与数据").font(.system(size: 14, weight: .semibold)).foregroundStyle(Ink.text)
                    Text("实验记录 · 笔记本与书写").font(.system(size: 13)).foregroundStyle(Ink.text)
                    Text("研究数据库 · 分层数据").font(.system(size: 13)).foregroundStyle(Ink.text)
                }
            }.padding(24).background(Ink.chrome)
            try render(comparison, name: "comparison-\(scheme)", width: 440, height: 192, dark: dark)
        }
        let report: [String: Any] = ["checks": checks, "count": checks.count, "result": "passed", "scope": "Original vector geometry, native offscreen render, exact 40pt hit target and unchanged labels. Not installed-app GUI acceptance.", "modelCalls": 0, "userDataTouched": false]
        try JSONSerialization.data(withJSONObject: report, options: [.prettyPrinted, .sortedKeys]).write(to: out.appendingPathComponent("verification.json"))
        print("\(checks.count) checks passed")
    }
}
