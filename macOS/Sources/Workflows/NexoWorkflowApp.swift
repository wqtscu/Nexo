import AppKit
import SwiftUI

#if NEXO_WORKFLOW_ONLY
@main
struct NexoWorkflowApp: App {
    @NSApplicationDelegateAdaptor(WorkflowAppDelegate.self) private var delegate

    var body: some Scene {
        Window("Nexo", id: "workflows") {
            WorkflowWorkspace(model: delegate.model)
                .frame(minWidth: 860, minHeight: 560)
                .task { await delegate.model.start() }
                .onOpenURL { url in delegate.model.openWorkflowURL(url) }
        }
        .defaultSize(width: 1160, height: 760)
        .commands {
            CommandGroup(after: .importExport) {
                Button("导入工作流…") { delegate.model.openPackage() }
                    .keyboardShortcut("i", modifiers: [.command, .shift])
            }
        }
    }
}

@MainActor
final class WorkflowAppDelegate: NSObject, NSApplicationDelegate {
    let model = WorkflowModel()

    func applicationWillTerminate(_ notification: Notification) {
        model.stop()
    }
}
#endif

@MainActor
final class WorkflowModel: ObservableObject {
    @Published private(set) var library: [[String: Any]] = []
    @Published private(set) var drafts: [[String: Any]] = []
    @Published private(set) var tasks: [[String: Any]] = []
    @Published private(set) var models: [[String: Any]] = []
    @Published private(set) var modelDefault = ""
    @Published private(set) var packagePython = ""
    @Published private(set) var codexConfiguration = ""
    @Published private(set) var status = "正在载入工作流库…"
    @Published var catalog: [String: Any] = [:]
    @Published var showCatalog = false
    private var catalogPath: String?
    @Published var error: String?
    @Published var busy = false
    private var bridge: CoreBridge?
    private let root: URL?
    private let workflowDirectory: URL?

    init(root: URL? = nil, workflowDirectory: URL? = nil) {
        self.root = root ?? Bundle.main.resourceURL?.appendingPathComponent("core", isDirectory: true)
        self.workflowDirectory = workflowDirectory
    }

    func start() async {
        guard bridge == nil else { return }
        do {
            guard let root else {
                throw WorkflowInputError("无法定位 Nexo 工作流运行时")
            }
            bridge = try CoreBridge(root: root, serverScript: "app/workflows/cli.cjs", serverArguments: ["desktop"], workflowDirectory: workflowDirectory)
            bridge?.onDisconnect = { [weak self] message in
                self?.bridge = nil
                self?.status = "工作流服务已退出"
                self?.error = message
            }
            let state = try await rpc("bootstrap")
            apply(state)
            models = state.objects("models")
            modelDefault = state.string("defaultModel")
            codexConfiguration = state.string("codex")
            packagePython = state.string("packagePython")
            status = ""
        } catch {
            status = "工作流服务启动失败"
            self.error = error.localizedDescription
        }
    }

    func stop() { bridge?.stop(waitForExit: true) }

    func rpc(_ method: String, _ args: [String: Any] = [:]) async throws -> [String: Any] {
        guard let bridge else { throw WorkflowInputError("工作流服务尚未连接") }
        return try await bridge.call(method, args)
    }

    private func apply(_ state: [String: Any]) {
        library = state.objects("workflows")
        drafts = state.objects("drafts")
        tasks = state.objects("tasks")
    }

    func refresh() async throws { apply(try await rpc("workflow_list")) }

    func chooseRuntime() {
        guard let url = chooseFile(title: "选择工作流专用环境的 Python 解释器") else { return }
        perform { self.packagePython = try await self.rpc("workflow_runtime", ["path": url.path]).string("path") }
    }

    func clearRuntime() {
        perform { self.packagePython = try await self.rpc("workflow_runtime", ["path": ""]).string("path") }
    }

    func perform(_ action: @escaping @MainActor () async throws -> Void) {
        guard !busy else { return }
        busy = true
        Task {
            defer { busy = false }
            do { try await action() }
            catch { self.error = error.localizedDescription }
        }
    }

    func openPackage() {
        guard let file = chooseFile(title: "导入工作流包或共同验收标准") else { return }
        openWorkflowURL(file)
    }

    func openWorkflowURL(_ file: URL) {
        guard file.isFileURL else { return }
        perform {
            await self.start()
            let kind = file.pathExtension.lowercased()
            if kind == "nexocatalog" {
                self.catalog = try await self.rpc("workflow_catalog_file", ["path": file.path]).object("catalog")
                self.catalogPath = file.path
                self.showCatalog = true
                return
            }
            let method = kind == "nexotask" ? "workflow_task_file" : "workflow_import_file"
            _ = try await self.rpc(method, ["path": file.path])
            try await self.refresh()
        }
    }

    func openShareLink(_ url: String) {
        perform {
            let response = try await self.rpc("workflow_browse_catalog", ["url": url])
            let available = response.object("catalog")
            if available.isEmpty { try await self.refresh() }
            else {
                self.catalogPath = nil
                self.catalog = available
                self.showCatalog = true
            }
        }
    }

    func installCatalogItem(_ item: [String: Any]) {
        perform {
            var request: [String: Any] = ["ref": item.object("ref")]
            if let catalogPath = self.catalogPath { request["path"] = catalogPath }
            else { request["url"] = item.string("url") }
            _ = try await self.rpc("workflow_catalog_install", request)
            try await self.refresh()
        }
    }

    func chooseFile(title: String) -> URL? {
        let panel = NSOpenPanel()
        panel.title = title
        panel.canChooseDirectories = false
        panel.allowsMultipleSelection = false
        return panel.runModal() == .OK ? panel.url : nil
    }

    func saveURL(_ name: String) -> URL? {
        let panel = NSSavePanel()
        panel.nameFieldStringValue = name
        panel.canCreateDirectories = true
        return panel.runModal() == .OK ? panel.url : nil
    }
}

struct WorkflowInputError: LocalizedError {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
}

func workflowJSON(_ object: Any) -> String {
    guard JSONSerialization.isValidJSONObject(object),
          let data = try? JSONSerialization.data(withJSONObject: object, options: [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes])
    else { return "" }
    return String(decoding: data, as: UTF8.self)
}

func workflowObject(_ json: String) throws -> [String: Any] {
    guard let object = try JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any] else {
        throw WorkflowInputError("请输入一个 JSON 对象")
    }
    return object
}

func workflowReference(_ item: [String: Any]) -> [String: Any] {
    ["id": item.string("id"), "version": item.string("version"), "digest": item.string("digest")]
}
