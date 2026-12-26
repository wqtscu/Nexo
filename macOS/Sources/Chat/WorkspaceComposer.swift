import SwiftUI

struct ChatAttachmentMenu<Items: View>: View {
    @ViewBuilder let items: () -> Items

    var body: some View {
        Menu(content: items) {
            Image(systemName: "plus").font(.system(size: 16, weight: .medium))
                .foregroundStyle(Ink.text).frame(width: 30, height: 30)
                .contentShape(Circle())
        }
        .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
        .accessibilityLabel(L("添加附件与上下文"))
    }
}

struct WorkspaceComposer<Context: View, Leading: View, Capacity: View, Stop: View>: View {
    let editor: ComposerEditor
    var editorHeight: CGFloat = 48
    var editorIdentifier = "chat.composer"
    var compact = false
    var highlighting = false
    var hidesModelPicker = false
    var running = false
    let modelsLocked: Bool
    let canSend: Bool
    let sendTitle: String
    var sendHelp: String? = nil
    var sendIdentifier = "chat.send"
    @ViewBuilder let context: () -> Context
    @ViewBuilder let leading: () -> Leading
    @ViewBuilder let capacity: () -> Capacity
    @ViewBuilder let stop: () -> Stop

    private var mainChat: Bool { editorIdentifier == "chat.composer" && !compact }

    @ViewBuilder private var input: some View {
        if mainChat {
            // Mirror the native editor's font and insets. Keep its first responder, selection
            // and IME state intact while wrapping, then let its own scroll view take over.
            Text(verbatim: String(editor.text.prefix(1800)) + "\u{200B}")
                .font(.system(size:14)).lineLimit(7)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, 5).padding(.vertical, 7)
                .frame(maxWidth: .infinity, minHeight: editorHeight)
                .hidden().accessibilityHidden(true).allowsHitTesting(false)
                .overlay { editor.accessibilityIdentifier(editorIdentifier) }
        } else {
            editor.frame(height: editorHeight).accessibilityIdentifier(editorIdentifier)
        }
    }

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: mainChat ? 24:16, style: .continuous)
        VStack(alignment: .leading, spacing: 0) {
            context()
            input.padding(.horizontal, 16).padding(.top, mainChat ? 12 : 8)
            HStack(spacing: mainChat ? 8 : 6) {
                leading()
                Spacer(minLength: 2)
                capacity()
                if !hidesModelPicker { ModelPickerButton(showContext:mainChat).disabled(modelsLocked) }
                VoiceInputButton(contextID: editor.contextID) { value in
                    editor.text += (editor.text.isEmpty ? "" : "\n") + value
                    editor.onChange()
                }
                stop().background(mainChat ? Ink.selected.opacity(0.75) : Color.clear, in: Circle())
                if !running || canSend {
                    ChatSendButton(enabled: canSend, title: sendTitle, action: editor.onSend)
                        .help(sendHelp ?? sendTitle).accessibilityIdentifier(sendIdentifier)
                }
            }.padding(.horizontal, mainChat ? 12:10).padding(.bottom, compact ? 8:11)
        }
        .background(mainChat ? Ink.surface : Ink.composer, in: shape)
        .overlay(shape.strokeBorder(highlighting ? Ink.accent : Ink.line).allowsHitTesting(false))
        .shadow(color: .black.opacity(mainChat ? 0.055 : 0.02), radius: mainChat ? 9 : 4, y: mainChat ? 3 : 1)
    }
}
