import SwiftUI

/// Distinct silhouettes for writing records and exploring structured data.
/// Original vectors on a 24-point grid, optically sized to sit beside SF Symbols.
enum ResearchNavigationDestination: String, CaseIterable {
    case notebook, database
    var title: String { self == .notebook ? "实验记录" : "研究数据库" }
}

struct ResearchNavigationButton: View {
    let destination: ResearchNavigationDestination
    var selected = false
    let action: () -> Void
    @State private var hovered = false
    @Environment(\.isEnabled) private var isEnabled

    var body: some View {
        Button(action: action) {
            ResearchNavigationIcon(destination: destination)
                .frame(width: 20, height: 20)
                .foregroundStyle(selected ? Ink.accent : Ink.muted)
                .frame(width: 30, height: 30)
                .background(selected ? Ink.soft : hovered ? Ink.selected : Color.clear,
                            in: RoundedRectangle(cornerRadius: 6))
                .frame(width: 40, height: 40)
                .background(selected ? Ink.selected.opacity(0.8) : Color.clear,
                            in: RoundedRectangle(cornerRadius: 14))
                .contentShape(RoundedRectangle(cornerRadius: 14))
        }
        .buttonStyle(.plain)
        .opacity(isEnabled ? 1 : 0.42)
        .onHover { hovered = $0 }
        .help(L(destination.title))
        .accessibilityLabel(L(destination.title))
        .accessibilityIdentifier("research.navigation.\(destination.rawValue)")
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

struct ResearchNavigationIcon: View {
    let destination: ResearchNavigationDestination
    var body: some View {
        GeometryReader { proxy in
            ResearchNavigationGlyph(destination: destination)
                .stroke(style: StrokeStyle(lineWidth: min(proxy.size.width, proxy.size.height) * 1.65 / 24,
                                           lineCap: .round, lineJoin: .round))
        }
        .aspectRatio(1, contentMode: .fit)
        .accessibilityHidden(true)
    }
}

struct ResearchNavigationGlyph: Shape {
    let destination: ResearchNavigationDestination
    func path(in rect: CGRect) -> Path {
        var p = Path()
        switch destination {
        case .notebook:
            // A bound, ruled page with a writing pencil; unlike the literature books.
            p.move(to: CGPoint(x: 16, y: 5.5))
            p.addLine(to: CGPoint(x: 16, y: 4.5))
            p.addQuadCurve(to: CGPoint(x: 14.5, y: 3), control: CGPoint(x: 16, y: 3))
            p.addLine(to: CGPoint(x: 5, y: 3))
            p.addQuadCurve(to: CGPoint(x: 3.5, y: 4.5), control: CGPoint(x: 3.5, y: 3))
            p.addLine(to: CGPoint(x: 3.5, y: 19.5))
            p.addQuadCurve(to: CGPoint(x: 5, y: 21), control: CGPoint(x: 3.5, y: 21))
            p.addLine(to: CGPoint(x: 14.5, y: 21))
            p.addQuadCurve(to: CGPoint(x: 16, y: 19.5), control: CGPoint(x: 16, y: 21))
            p.addLine(to: CGPoint(x: 16, y: 18.5))
            p.move(to: CGPoint(x: 7, y: 3))
            p.addLine(to: CGPoint(x: 7, y: 21))
            p.move(to: CGPoint(x: 10, y: 7))
            p.addLine(to: CGPoint(x: 12.5, y: 7))
            p.move(to: CGPoint(x: 10, y: 10.5))
            p.addLine(to: CGPoint(x: 11.5, y: 10.5))
            // Pencil and its graphite tip stay clear of the binding and page rules.
            p.move(to: CGPoint(x: 12, y: 14.5))
            p.addLine(to: CGPoint(x: 18.8, y: 7.7))
            p.addQuadCurve(to: CGPoint(x: 20.2, y: 7.7), control: CGPoint(x: 19.5, y: 7))
            p.addLine(to: CGPoint(x: 21.3, y: 8.8))
            p.addQuadCurve(to: CGPoint(x: 21.3, y: 10.2), control: CGPoint(x: 22, y: 9.5))
            p.addLine(to: CGPoint(x: 14.5, y: 17))
            p.addLine(to: CGPoint(x: 11.3, y: 17.7))
            p.closeSubpath()
            p.move(to: CGPoint(x: 17.5, y: 9))
            p.addLine(to: CGPoint(x: 20, y: 11.5))
        case .database:
            // Three rounded data layers: a database, rather than a physical drive.
            p.addEllipse(in: CGRect(x: 3.5, y: 3, width: 17, height: 6))
            p.move(to: CGPoint(x: 3.5, y: 6))
            p.addLine(to: CGPoint(x: 3.5, y: 18))
            p.addCurve(to: CGPoint(x: 20.5, y: 18),
                       control1: CGPoint(x: 3.5, y: 22), control2: CGPoint(x: 20.5, y: 22))
            p.addLine(to: CGPoint(x: 20.5, y: 6))
            p.move(to: CGPoint(x: 3.5, y: 12))
            p.addCurve(to: CGPoint(x: 20.5, y: 12),
                       control1: CGPoint(x: 3.5, y: 16), control2: CGPoint(x: 20.5, y: 16))
        }
        let scale = min(rect.width, rect.height) / 24
        return p.applying(CGAffineTransform(scaleX: scale, y: scale))
            .applying(CGAffineTransform(translationX: rect.midX - 12 * scale, y: rect.midY - 12 * scale))
    }
}
