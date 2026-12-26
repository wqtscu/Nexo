import SwiftUI

@main
struct NexoApp: App {
    @StateObject private var notebook = Notebook()
    @Environment(\.scenePhase) private var phase
    @Environment(\.colorScheme) private var scheme

    var body: some Scene {
        WindowGroup {
            TabView {
                Journal(pendingOnly: false)
                    .tabItem { Label("现场", systemImage: "book.closed") }
                Journal(pendingOnly: true)
                    .tabItem { Label("跟进", systemImage: "checklist") }
            }
            .environmentObject(notebook)
            .tint(scheme == .dark ? Color(red: 0.25, green: 0.83, blue: 0.75)
                                   : Color(red: 0.0, green: 0.44, blue: 0.40))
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
