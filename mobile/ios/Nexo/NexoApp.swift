import SwiftUI

@main
struct NexoApp: App {
    @StateObject private var notebook = Notebook()
    @Environment(\.scenePhase) private var phase

    var body: some Scene {
        WindowGroup {
            JournalTabs()
                .environmentObject(notebook)
                #if DEBUG && targetEnvironment(simulator)
                // The simulator can report a different appearance from the app window.
                .preferredColorScheme(ProcessInfo.processInfo.arguments.contains("-NexoDarkPreview") ? .dark : nil)
                #endif
                .privacySensitive()
                .overlay {
                    if phase == .background {
                        Color(uiColor: .systemBackground).ignoresSafeArea()
                    }
                }
                .onChange(of: phase) {
                    if phase == .active && notebook.unavailable { notebook.reload() }
                }
        }
    }
}

private struct JournalTabs: View {
    var body: some View {
        TabView {
            Journal(pendingOnly: false)
                .tabItem { Label("现场", systemImage: "book.closed") }
            Journal(pendingOnly: true)
                .tabItem { Label("跟进", systemImage: "checklist") }
            Projects()
                .tabItem { Label("项目", systemImage: "folder") }
        }
        .tint(Color.lagoon)
    }
}
