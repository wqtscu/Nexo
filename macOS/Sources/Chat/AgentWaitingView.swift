import SwiftUI

struct AgentWaitingView: View {
    @EnvironmentObject private var m: WorkspaceModel
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let status = L(m.currentStatus.isEmpty ? "正在处理" : m.currentStatus)
        let staticStatus = reduceMotion || m.settings.object("preferences")["reduceMotion"] as? Bool == true
        HStack(spacing: 9) {
            if staticStatus {
                Image(systemName: "hourglass").accessibilityHidden(true)
            } else {
                ProgressView().controlSize(.small).accessibilityHidden(true)
            }
            Text(status).font(.body).lineLimit(2).help(status)
        }
        .foregroundStyle(Ink.muted)
        .frame(minHeight: 26)
        .accessibilityElement(children: .combine)
    }
}
