import SwiftUI

@main
struct NexoApp: App {
    @StateObject private var notebook = Notebook()
    @Environment(\.scenePhase) private var phase

    var body: some Scene {
        WindowGroup {
            ResearchHome()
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
