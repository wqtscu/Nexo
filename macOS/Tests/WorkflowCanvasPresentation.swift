import AppKit
import SwiftUI
import ApplicationServices

// Run in this process with synthetic data. No external UI automation or desktop permissions.
@main @MainActor struct WorkflowCanvasPresentation {
    struct Failure: Error, CustomStringConvertible { let description: String; init(_ s: String) { description = s } }

    static func main() throws {
        let fm = FileManager.default
        let root = URL(fileURLWithPath: fm.currentDirectoryPath)
        let out = root.appendingPathComponent("build/workflow-canvas-qa")
        try fm.createDirectory(at: out, withIntermediateDirectories: true)
        let scratch = out.appendingPathComponent(UUID().uuidString)
        try fm.createDirectory(at: scratch, withIntermediateDirectories: true)
        defer { try? fm.removeItem(at: scratch) }
        _ = NSApplication.shared
        NSApp.setActivationPolicy(.prohibited)
        let bridge = try CoreBridge(root: root, dataRoot: scratch.appendingPathComponent("data"), workflowDirectory: scratch.appendingPathComponent("workflows"))
        defer { bridge.stop(waitForExit: true) }
        let model = WorkspaceModel(); model.bridge = bridge
        let window = NSWindow(contentRect: NSRect(x: -12000,y: -10000,width: 452,height: 540), styleMask: .borderless, backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        let host = NSHostingView(rootView: AnyView(AgentMarketView().environmentObject(model)))
        window.contentView = host
        host.frame = NSRect(x: 0, y: 0, width: 452, height: 540)
        NSApp.finishLaunching()
        let ownApplication = AXUIElementCreateApplication(getpid())
        _ = AXUIElementSetAttributeValue(ownApplication, "AXManualAccessibility" as CFString, kCFBooleanTrue)
        _ = AXUIElementSetAttributeValue(ownApplication, "AXEnhancedUserInterface" as CFString, kCFBooleanTrue)
        window.setFrameOrigin(NSPoint(x: -12000, y: -10000))
        window.orderBack(nil)
        defer { window.close() }

        func settle(_ seconds: Double = 0.10) {
            let end = Date().addingTimeInterval(seconds)
            repeat { RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.015)); host.layoutSubtreeIfNeeded() } while Date() < end
        }
        func attribute(_ obj: NSObject, _ key: String) -> AnyObject? {
            let sel = NSSelectorFromString(key)
            return obj.responds(to: sel) ? obj.perform(sel)?.takeUnretainedValue() : nil
        }
        func strings(_ obj: NSObject) -> [String] {
            ["accessibilityIdentifier","accessibilityLabel","accessibilityTitle","accessibilityValue","accessibilityPlaceholderValue"]
                .compactMap { attribute(obj, $0) as? String }
        }
        func elements(_ obj: NSObject) -> [NSObject] {
            let children = (attribute(obj, "accessibilityChildren") as? [NSObject]) ?? []
            return [obj] + children.flatMap(elements)
        }
        func find(_ s: String, timeout: Double = 4) throws -> NSObject {
            let deadline = Date().addingTimeInterval(timeout)
            repeat {
                settle(0.025)
                if let match = elements(host).first(where: { strings($0).contains(s) }) { return match }
            } while Date() < deadline
            throw Failure("Cannot find \(s) in \(elements(host).map(strings))")
        }
        func press(_ s: String) throws {
            let item = try find(s), sel = NSSelectorFromString("accessibilityPerformPress")
            guard item.responds(to: sel) else { throw Failure("No press action for \(s)") }
            typealias Action = @convention(c) (NSObject, Selector) -> Bool
            if let toggle = item as? NSSwitch {
                toggle.state = toggle.state == .on ? .off : .on
                guard toggle.sendAction(toggle.action, to: toggle.target) else { throw Failure("Unavailable switch " + s) }
                settle(0.22)
                return
            }
            if !unsafeBitCast(item.method(for: sel), to: Action.self)(item, sel) {
                func controls(_ v: NSView) -> [NSSegmentedControl] {
                    [v as? NSSegmentedControl].compactMap { $0 } + v.subviews.flatMap(controls)
                }
                guard let control = controls(host).first(where: { control in
                    (0..<control.segmentCount).contains { control.label(forSegment: $0) == s }
                }), let segment = (0..<control.segmentCount).first(where:{control.label(forSegment: $0) == s}) else {
                    throw Failure("Unavailable action \(s), \(type(of:item)), \(strings(item)), role \(attribute(item,"accessibilityRole") ?? "unknown" as NSString)")
                }
                control.selectedSegment = segment
                guard control.sendAction(control.action, to: control.target) else { throw Failure("Unavailable segment " + s) }
            }
            settle(0.22)
        }
        func screenshot(_ file: String) throws {
            settle()
            guard let bitmap = host.bitmapImageRepForCachingDisplay(in: host.bounds) else { throw Failure("No image") }
            host.cacheDisplay(in: host.bounds, to: bitmap)
            try bitmap.representation(using:.png,properties:[:])!.write(to:out.appendingPathComponent(file + ".png"))
        }
        func log(_ text: String) { print("PASS " + text); fflush(stdout) }

        try screenshot("market-452")
        try press("新建")
        try press("workflow.addNode")
        for id in ["input","transform","decision","display","output","control"] { _ = try find("workflow.component." + id) }
        try screenshot("fresh-452")
        log("Agent editor offers six general node roles in a 452 pt viewport")
        try press("workflow.component.input")
        _ = try find("workflow.node.input")
        try press("workflow.addNode")
        try press("workflow.component.transform")
        _ = try find("workflow.node.transform")
        try press("workflow.multiselect")
        try press("workflow.node.input")
        _ = try find("已选 2 个组件")
        try press("workflow.node.transform")
        _ = try find("修改「输入」")
        log("UI can add a graph node to the selection and remove another")
        try press("workflow.form")
        _ = try find("修订 3")
        var stored: Result<String, Error>?
        Task {
            do {
                let list = try await model.call("marketDrafts")
                guard let id = list.objects("drafts").first?.string("id") else { throw Failure("Draft missing") }
                stored = .success(try await model.call("marketReadDraft", ["id": id]).object("workflow").string("interface"))
            } catch { stored = .failure(error) }
        }
        let deadline = Date().addingTimeInterval(4)
        while stored == nil, Date() < deadline { settle(0.02) }
        guard try stored?.get() == "form" else { throw Failure("Form setting was not saved") }
        log("the optional run form is saved in the selected draft")
        _ = try find("发布到本机市场")
        try screenshot("draft-452")
        window.setContentSize(NSSize(width: 950,height: 680)); settle()
        try screenshot("draft-950")
        try press("workflow.back")
        _ = try find("新建")
        log("return restores the market in the same window")
        host.rootView = AnyView(MarketParameterForm(ports:["threshold":["type":"number","description":"阈值"]]).environmentObject(model).padding(24).frame(maxWidth: .infinity, maxHeight: .infinity).background(Color(nsColor: .windowBackgroundColor)))
        try press("运行参数")
        _ = try find("阈值")
        try press("运行")
        _ = try find("请输入有效数值 threshold")
        try screenshot("parameter-form")
        log("the chat form opens, displays the numeric parameter, and validates input before running")
    }
}
