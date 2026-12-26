import SwiftUI

struct WorkspacePageBack: Equatable {
    let id: UUID
    let perform: () -> Void
    static func == (lhs: Self, rhs: Self) -> Bool { lhs.id == rhs.id }
}

struct WorkspacePageBackKey: PreferenceKey {
    static let defaultValue: WorkspacePageBack? = nil
    static func reduce(value: inout WorkspacePageBack?, nextValue: () -> WorkspacePageBack?) {
        if let next = nextValue() { value = next }
    }
}

private struct WorkspaceDestination<Content: View>: View {
    @Environment(\.dismiss) private var dismiss
    @State private var id = UUID()
    let content: Content

    var body: some View {
        content
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .background(Ink.canvas)
            .navigationBarBackButtonHidden()
            .background { Color.clear.preference(key: WorkspacePageBackKey.self, value: WorkspacePageBack(id: id, perform: { dismiss() })) }
    }
}

extension View {
    func workspacePage<Destination: View>(isPresented: Binding<Bool>, onDismiss: (() -> Void)? = nil,
                                          @ViewBuilder content: @escaping () -> Destination) -> some View {
        navigationDestination(isPresented: isPresented) { WorkspaceDestination(content: content()) }
            .onChange(of: isPresented.wrappedValue) { previous, current in
                if previous && !current { onDismiss?() }
            }
    }

    func workspacePage<Item, Destination: View>(item: Binding<Item?>,
                                                @ViewBuilder content: @escaping (Item) -> Destination) -> some View {
        let visible = Binding(get: { item.wrappedValue != nil }, set: { if !$0 { item.wrappedValue = nil } })
        return workspacePage(isPresented: visible) {
            if let value = item.wrappedValue { content(value) }
        }
    }
}
