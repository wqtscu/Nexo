import SwiftUI

extension Color {
    static let paper = Color(uiColor: .systemBackground)
    static let ink = Color(uiColor: .label)
}

struct FieldAction: ButtonStyle {
    @Environment(\.isEnabled) private var enabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.headline)
            .multilineTextAlignment(.center)
            .foregroundStyle(Color.paper)
            .frame(maxWidth: .infinity, minHeight: 24)
            .padding(.horizontal, 14).padding(.vertical, 13)
            .background(Color.ink, in: Capsule())
            .opacity(enabled ? (configuration.isPressed ? 0.75 : 1) : 0.4)
    }
}

struct ReaderMark: View {
    @Environment(\.colorScheme) private var scheme
    var size: CGFloat = 86

    // The app icon's artwork is also bundled as a standalone PNG, not an image set.
    private static let artwork = Bundle.main.path(forResource: "Nexo", ofType: "png")
        .flatMap { UIImage(contentsOfFile: $0) }
        .map { Image(uiImage: $0) } ?? Image(systemName: "book.fill")

    var body: some View {
        Self.artwork
            .resizable().scaledToFit().frame(width: size, height: size)
            .background(scheme == .dark ? Color.white : Color.clear, in: Circle())
            .accessibilityHidden(true)
    }
}

// Keep unsent notes per window and per record across back navigation.
// Never store them in scene restoration data or the shared notebook.
@Observable final class ReplyDrafts {
    struct Reply {
        var text = ""
        var field: RecordField
    }
    var values: [UUID: Reply] = [:]
}

struct Composer<Options: View>: View {
    @Binding var text: String
    let placeholder: String
    let submit: () -> Void
    @ViewBuilder let options: () -> Options
    @Environment(\.dynamicTypeSize) private var type
    @Environment(\.verticalSizeClass) private var height
    @Environment(\.accessibilityReduceTransparency) private var solid

    private var empty: Bool { text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    var body: some View {
        HStack(alignment: .bottom, spacing: 4) {
            Menu(content: options) {
                Image(systemName: "plus")
                    .font(.title3.weight(.medium))
                    .frame(width: 44, height: 44).contentShape(Circle())
            }
            .accessibilityLabel("更多选项").accessibilityIdentifier("composer.options")
            TextField(placeholder, text: $text, axis: .vertical)
                .textFieldStyle(.plain).autocorrectionDisabled()
                .lineLimit(1...(height == .compact || type.isAccessibilitySize ? 2 : 5))
                .frame(minHeight: 44)
                .accessibilityLabel(placeholder).accessibilityIdentifier("composer.input")
            Button(action: submit) {
                Image(systemName: "arrow.up")
                    .font(.body.weight(.semibold)).foregroundStyle(Color.paper)
                    .frame(width: 34, height: 34)
                    .background(Color.ink.opacity(empty ? 0.3 : 1), in: Circle())
                    .frame(width: 44, height: 44).contentShape(Circle())
            }
            .buttonStyle(.plain).disabled(empty)
            .accessibilityLabel("保存到本机").accessibilityIdentifier("composer.send")
        }
        .padding(6)
        .background {
            let shape = RoundedRectangle(cornerRadius: 28, style: .continuous)
            if #available(iOS 26, *), !solid {
                Color.clear.glassEffect(.regular, in: shape)
            } else {
                shape.fill(Color(uiColor: .secondarySystemBackground))
                    .overlay(shape.stroke(.quaternary, lineWidth: 1))
            }
        }
        .frame(maxWidth: 660).padding(.horizontal, 16).padding(.vertical, 8)
        .frame(maxWidth: .infinity)
    }
}
