import SwiftUI

struct VoiceInputButton: View {
    @EnvironmentObject private var m: WorkspaceModel
    @StateObject private var voice = VoiceInput()
    var contextID: String? = nil
    var receive: (String) -> Void
    private var currentContext: String { contextID ?? m.selectedID }

    private var title: String {
        switch voice.stage {
        case .idle: return L("语音输入 · 本机转写")
        case .requestingPermission: return L("等待麦克风授权")
        case .preparing: return L("正在准备录音")
        case .recording: return L("停止录音并转写")
        case .transcribing: return L("正在本机转写")
        }
    }

    var body: some View {
        HStack(spacing: 5) {
            switch voice.stage {
            case .idle:
                Button(action: start) {
                    Image(systemName: "mic").foregroundStyle(Ink.muted).frame(width: 28, height: 28)
                }
                .buttonStyle(.plain).help(title).accessibilityLabel(title)
            case .recording:
                Button(action: voice.stop) {
                    Label(L("停止录音"), systemImage: "stop.circle.fill")
                        .foregroundStyle(Color.red).font(.caption).frame(height: 28)
                }
                .buttonStyle(.plain).help(title).accessibilityLabel(title)
                SmallButton(icon: "xmark", title: "取消录音", action: voice.cancel)
            case .requestingPermission, .preparing, .transcribing:
                HStack(spacing: 5) {
                    ProgressView().controlSize(.mini)
                    Text(title).font(.caption).foregroundStyle(Ink.muted)
                }
                .frame(height: 28).accessibilityElement(children: .ignore).accessibilityLabel(title)
                if voice.stage == .transcribing {
                    SmallButton(icon: "xmark", title: "取消转写", action: voice.cancel)
                }
            }
        }
        .onChange(of: voice.issue) { previous, issue in
            if !issue.isEmpty { m.error = issue }
            else if m.error == previous { m.error = nil }
        }
        .onChange(of: currentContext) { _, _ in voice.cancel() }
        .onDisappear { voice.cancel() }
    }

    private func start() {
        let context = currentContext
        voice.start(call: { method, params in try await m.call(method, params) }) { text in
            if currentContext == context { receive(text) }
        }
    }
}
