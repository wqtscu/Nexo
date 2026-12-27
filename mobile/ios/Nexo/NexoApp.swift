import SwiftUI

@main
struct NexoApp: App {
    @StateObject private var notebook = Notebook()
    @Environment(\.scenePhase) private var phase
    private var tint: Color {
        Color(uiColor: UIColor { traits in
            traits.userInterfaceStyle == .dark
                ? UIColor(red: 0.25, green: 0.83, blue: 0.75, alpha: 1)
                : UIColor(red: 0, green: 0.44, blue: 0.40, alpha: 1)
        })
    }

    var body: some Scene {
        WindowGroup {
            TabView {
                Journal(pendingOnly: false)
                    .tabItem { Label("现场", systemImage: "book.closed") }
                Journal(pendingOnly: true)
                    .tabItem { Label("跟进", systemImage: "checklist") }
            }
            .environmentObject(notebook)
            .tint(tint)
            #if DEBUG && targetEnvironment(simulator)
            // The test runner's appearance can differ from the app window.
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
