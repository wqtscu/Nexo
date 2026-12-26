import SwiftUI
import AppKit

@main enum NexoLauncher {
    @MainActor static func main() {
        let arguments = Array(CommandLine.arguments.dropFirst())
        if arguments == ["--local-text-embeddings"] {
            LocalTextEmbeddings.run()
        } else if arguments == ["--local-sample-labels"] {
            SampleLabelReader.run()
        } else {
            NexoApp.main()
        }
    }
}

struct NexoApp:App {
    @NSApplicationDelegateAdaptor(AppDelegate.self) var delegate
    @StateObject var model=WorkspaceModel()
    var body:some Scene {
        Window(Bundle.main.object(forInfoDictionaryKey:"CFBundleDisplayName") as? String ?? "Nexo（内索）",id:"workspace") {
            WorkspaceView().environmentObject(model).frame(minWidth:560,minHeight:540)
                .background(WorkspaceWindowAttachment { window in
                    delegate.model=model
                    delegate.attach(window)
                })
        }.windowStyle(.hiddenTitleBar).defaultSize(width:1320,height:850)
        .commands {
            CommandGroup(replacing:.newItem){Button(L("新建…")){model.newWorkspace()}.keyboardShortcut("n")}
            CommandGroup(after:.newItem){Button(L("导入数据…")){model.importFiles()}.keyboardShortcut("o");Button(L("图形样例…")){model.openChatTool(\.showingGallery)}.keyboardShortcut("t",modifiers:[.command,.shift])}
            CommandGroup(replacing:.appSettings){Button(L("设置…")){model.showingSettings=true}.keyboardShortcut(",")}
            CommandMenu(L("前往")) {
                Button(L("聊天")) {model.showSection(.chat);model.setFocusMode("chat")}.keyboardShortcut("1").disabled(model.showingSettings || model.changingResearchLocation || model.navigating)
                Button(L("文献库")) {model.showSection(.literature)}.keyboardShortcut("2").disabled(model.showingSettings || model.changingResearchLocation || model.navigating)
                Button(L("数据库")) {model.openProjectHub()}.keyboardShortcut("3").disabled(model.showingSettings || model.changingResearchLocation || model.navigating)
                Button("Tools") {model.openTools()}.keyboardShortcut("4").disabled(model.showingSettings || model.changingResearchLocation || model.navigating)
            }
            CommandMenu(L("聊天")) {
                Button(L("引用图表、数据或图片")){model.openReferences()}.keyboardShortcut("k")
                Button(L("显示聊天记录")){model.assemblyFocus=false;model.showingHistory.toggle()}.keyboardShortcut("j")
                Button(L("导出当前图")){model.export()}.keyboardShortcut("e",modifiers:[.command,.shift]).disabled(model.artifact.isEmpty)
                Divider()
                Button(L("紧凑窗口")){NSApp.keyWindow?.setContentSize(NSSize(width:560,height:540))}.keyboardShortcut("1",modifiers:[.command,.shift])
                Button(L("标准窗口")){NSApp.keyWindow?.setContentSize(NSSize(width:1100,height:760))}.keyboardShortcut("2",modifiers:[.command,.shift])
                Button(L("宽屏窗口")){NSApp.keyWindow?.setContentSize(NSSize(width:1320,height:850))}.keyboardShortcut("3",modifiers:[.command,.shift])
            }
        }
    }
}

private struct WorkspaceWindowAttachment:NSViewRepresentable {
    let attach:(NSWindow)->Void
    func makeNSView(context:Context)->WorkspaceWindowProbe {WorkspaceWindowProbe(attach:attach)}
    func updateNSView(_ view:WorkspaceWindowProbe,context:Context){}
}

private final class WorkspaceWindowProbe:NSView {
    let attach:(NSWindow)->Void
    init(attach:@escaping (NSWindow)->Void) {self.attach=attach;super.init(frame:.zero)}
    required init?(coder:NSCoder) {nil}
    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        if let window {attach(window)}
    }
}

final class AppDelegate:NSObject,NSApplicationDelegate {
    var model:WorkspaceModel?
    private weak var workspaceWindow:NSWindow?
    func applicationDidFinishLaunching(_ notification:Notification){
        NSApp.setActivationPolicy(.regular)
        if let path=Bundle.main.path(forResource:"Nexo",ofType:"icns"){NSApp.applicationIconImage=NSImage(contentsOfFile:path)}
        startupLog.info("application launched")
    }
    func attach(_ window:NSWindow) {
        guard workspaceWindow !== window else{return}
        workspaceWindow=window
        window.titlebarAppearsTransparent=true
        window.backgroundColor=NSColor(Ink.sidebar)
        startupLog.info("workspace window attached")
    }
    func applicationShouldHandleReopen(_ sender:NSApplication,hasVisibleWindows:Bool)->Bool {
        guard !hasVisibleWindows,let workspaceWindow else{return true}
        workspaceWindow.deminiaturize(nil)
        workspaceWindow.makeKeyAndOrderFront(nil)
        return false
    }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender:NSApplication)->Bool {
        if let n=model?.notebook,n.dirty || n.busy {DispatchQueue.main.async{self.workspaceWindow?.makeKeyAndOrderFront(nil)};return false};return true
    }
    func applicationShouldTerminate(_ sender:NSApplication)->NSApplication.TerminateReply {
        if let n=model?.notebook,n.dirty || n.busy {
            model?.showSection(.notebook)
            let alert=NSAlert();alert.messageText="实验记录正在保存或有未保存修改";alert.informativeText="请等待保存完成；若保存失败，正文会留在编辑器中供你修正。";alert.addButton(withTitle:"返回实验记录");alert.runModal();return .terminateCancel
        };return .terminateNow
    }
    func applicationWillTerminate(_ notification:Notification){model?.bridge?.stop(waitForExit:true)}
}
