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
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        TabView {
            Journal(pendingOnly: false)
                .tabItem { Label("现场", systemImage: "book.closed") }
            Journal(pendingOnly: true)
                .tabItem { Label("跟进", systemImage: "checklist") }
        }
        .tint(scheme == .dark ? Color(red: 0.25, green: 0.83, blue: 0.75)
                             : Color(red: 0, green: 0.44, blue: 0.40))
    }
}
