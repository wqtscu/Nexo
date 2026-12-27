import SwiftUI

extension Color {
    static let paper = Color(uiColor: UIColor { traits in
        traits.userInterfaceStyle == .dark
            ? UIColor(red: 0.055, green: 0.078, blue: 0.078, alpha: 1)
            : UIColor(red: 0.982, green: 0.979, blue: 0.963, alpha: 1)
    })
    static let ink = Color(uiColor: UIColor { traits in
        traits.userInterfaceStyle == .dark
            ? UIColor(red: 0.92, green: 0.95, blue: 0.93, alpha: 1)
            : UIColor(red: 0.08, green: 0.16, blue: 0.16, alpha: 1)
    })
    static let lagoon = Color(uiColor: UIColor { traits in
        traits.userInterfaceStyle == .dark
            ? UIColor(red: 0.44, green: 0.84, blue: 0.76, alpha: 1)
            : UIColor(red: 0.015, green: 0.39, blue: 0.36, alpha: 1)
    })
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
            .background(Color.lagoon, in: Capsule())
            .opacity(enabled ? (configuration.isPressed ? 0.75 : 1) : 0.5)
    }
}

struct SignalDrawing: View {
    var body: some View {
        Canvas { context, size in
            let w = size.width, h = size.height
            let point = CGPoint(x: 0.68 * w, y: 0.28 * h)
            var grid = Path()
            for x in stride(from: point.x.truncatingRemainder(dividingBy: 16), to: w, by: 16) {
                for y in stride(from: 10.0 as CGFloat, to: h, by: 16) {
                    grid.addEllipse(in: CGRect(x: x, y: y, width: 1.5, height: 1.5))
                }
            }
            context.fill(grid, with: .color(.lagoon.opacity(0.22)))
            for i in (0...8).reversed() {
                let depth = CGFloat(i) / 8
                var trace = Path()
                trace.move(to: CGPoint(x: 0, y: h * (0.80 - 0.33 * depth)))
                trace.addCurve(to: CGPoint(x: 0.37 * w, y: h * (0.6 + 0.16 * depth)),
                               control1: CGPoint(x: w * 0.16, y: h * (0.80 - depth * 0.50)),
                               control2: CGPoint(x: w * 0.18, y: h * (0.12 + depth * 0.72)))
                trace.addCurve(to: CGPoint(x: point.x, y: point.y + depth * h * 0.55),
                               control1: CGPoint(x: 0.52 * w, y: h * (1.02 - depth * 0.7)),
                               control2: CGPoint(x: 0.56 * w, y: h * (0.28 + depth * 0.55)))
                trace.addCurve(to: CGPoint(x: w, y: h * (0.63 - depth * 0.33)),
                               control1: CGPoint(x: 0.8 * w, y: h * (0.28 + depth * 0.55)),
                               control2: CGPoint(x: 0.82 * w, y: h * (0.87 - depth * 0.3)))
                context.stroke(trace, with: .color(.lagoon.opacity(i == 0 ? 1 : 0.34)), lineWidth: i == 0 ? 2.2 : 1)
            }
            var cursor = Path()
            cursor.move(to: CGPoint(x: point.x, y: 4))
            cursor.addLine(to: CGPoint(x: point.x, y: h))
            context.stroke(cursor, with: .color(.lagoon.opacity(0.5)), style: .init(dash: [3, 4]))
            for (radius, color) in [(17.0 as CGFloat, Color.orange.opacity(0.17)), (8, .paper), (5.5, .orange)] {
                let rect = CGRect(x: point.x - radius, y: point.y - radius, width: radius * 2, height: radius * 2)
                context.fill(Path(ellipseIn: rect), with: .color(color))
            }
        }
        .accessibilityHidden(true)
    }
}
