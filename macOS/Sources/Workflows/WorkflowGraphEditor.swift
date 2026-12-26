import SwiftUI
import AppKit

struct WorkflowGraphEditor: View {
    let document: [String: Any]
    let editable: Bool
    var revision = 0
    let save: ([String: Any]) -> Void
    var openReference: (([String: Any]) -> Void)?
    var showsInspector = true
    var localizesNodeTitles = false
    var verticalLayout = false
    var onSelection: (String) -> Void = { _ in }
    var requestedSelection = ""
    var onGroupSelection: ([String]) -> Void = { _ in }
    @State private var group: Set<String> = []
    @State private var inspecting = false
    @State private var multiSelect = false
    @State private var selection = "inputs"
    @State private var text = ""
    @State private var editAll = false
    @State private var showCode = false
    @State private var error = ""

    private var nodes: [[String: Any]] { document.objects("nodes") }
    private var node: [String: Any] { nodes.first { $0.string("id") == selection } ?? [:] }
    private var levels: [[String]] {
        var positions = ["inputs": 0]
        var pending = nodes
        for _ in nodes.indices {
            guard !pending.isEmpty else { break }
            let ready = pending.filter { sources($0.object("bind")).allSatisfy { positions[$0] != nil } }
            guard !ready.isEmpty else { break }
            for item in ready {
                positions[item.string("id")] = (sources(item.object("bind")).compactMap { positions[$0] }.max() ?? 0) + 1
            }
            pending.removeAll { positions[$0.string("id")] != nil }
        }
        for item in pending { positions[item.string("id")] = 1 }
        positions["outputs"] = (positions.values.max() ?? 0) + 1
        let ordered = ["inputs"] + nodes.map { $0.string("id") } + ["outputs"]
        return (0...(positions["outputs"] ?? 1)).map { level in ordered.filter { positions[$0] == level } }
    }

    @ViewBuilder var body: some View {
        Group {
            if showsInspector { editor }
            else { graphViewport }
        }
        .onAppear { syncSelection(); loadText() }
        .onChange(of: requestedSelection) { _, _ in syncSelection() }
        .onChange(of: selection) { _, value in loadText(); onSelection(value) }
        .onChange(of: revision) { _, _ in
            if selection != "inputs" && selection != "outputs" && node.isEmpty { select("inputs", extend: false) }
            let retained = group.intersection(nodes.map { $0.string("id") })
            if retained != group { group = retained; onGroupSelection(group.sorted()) }
            loadText()
        }
    }

    private var graphViewport: some View {
        ZStack {
            Canvas { context, size in
                var dots = Path()
                for x in stride(from: CGFloat(10), to: size.width, by: 18) {
                    for y in stride(from: CGFloat(10), to: size.height, by: 18) {
                        dots.addEllipse(in: CGRect(x: x, y: y, width: 1.3, height: 1.3))
                    }
                }
                context.fill(dots, with: .color(.secondary.opacity(0.23)))
            }.accessibilityHidden(true)
            GeometryReader { proxy in
                ScrollView([.horizontal, .vertical]) {
                    graph.padding(22).frame(minWidth: proxy.size.width, minHeight: proxy.size.height)
                }
            }
        }.frame(minHeight: 106).clipShape(RoundedRectangle(cornerRadius:12))
    }

    private var editor: some View {
        VStack(spacing: 0) {
            graphViewport
            Divider()
            HStack {
                Label(group.count > 1 ? "已选 \(group.count) 个组件" : title(selection), systemImage: symbol(selection))
                    .font(.callout.weight(.semibold))
                Spacer()
                if editable && nodes.count > 1 {
                    Toggle("多选", isOn: $multiSelect)
                        .toggleStyle(.button).controlSize(.small)
                        .accessibilityIdentifier("workflow.multiselect")
                }
                if let openReference, !node.object("use").isEmpty {
                    Button("查看引用") { openReference(node.object("use")) }
                }
                Button(inspecting ? "收起定义" : "查看定义") { inspecting.toggle() }
                    .buttonStyle(.borderless)
            }.padding(10)
            if inspecting {
                VStack(alignment: .leading, spacing: 6) {
                    HStack {
                        if !editAll && !node.object("python").isEmpty {
                            Toggle("Python", isOn: $showCode).toggleStyle(.switch).controlSize(.mini)
                        }
                        Spacer()
                        Toggle("完整定义", isOn: $editAll).toggleStyle(.switch).controlSize(.mini)
                        if editable { Button("保存修改", action: saveText) }
                    }
                    if editable {
                        TextEditor(text: $text).font(.system(.caption, design: .monospaced))
                    } else {
                        ScrollView { Text(text).font(.system(.caption, design: .monospaced)).textSelection(.enabled) }
                    }
                    if !error.isEmpty { Text(error).font(.caption).foregroundStyle(.red) }
                }.padding(10).frame(minHeight: 100, idealHeight: 155, maxHeight: 220)
            }
        }
        .background(Color(nsColor: .controlBackgroundColor).opacity(0.45), in: RoundedRectangle(cornerRadius: 12))
        .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(.secondary.opacity(0.2)))
        .onChange(of: editAll) { _, _ in loadText() }
        .onChange(of: showCode) { _, _ in loadText() }
    }

    private func syncSelection() {
        if !requestedSelection.isEmpty, requestedSelection != selection { select(requestedSelection, extend: false) }
    }

    private func select(_ id: String, extend: Bool) {
        if id == "inputs" || id == "outputs" { group = [] }
        else if extend {
            if group.contains(id) { group.remove(id) } else { group.insert(id) }
        } else { group = [id] }
        selection = group.isEmpty ? (id == "outputs" ? "outputs" : "inputs") : group.contains(id) ? id : group.sorted()[0]
        onGroupSelection(group.sorted())
    }

    private func symbol(_ id: String) -> String {
        if id == "inputs" { return "tray.and.arrow.down" }
        if id == "outputs" { return "tray.and.arrow.up" }
        if let item = nodes.first(where: { $0.string("id") == id }), !item.object("use").isEmpty { return "shippingbox" }
        switch id.split(separator: "_").first {
        case "read": return "doc.text"
        case "plot": return "chart.xyaxis.line"
        case "export": return "square.and.arrow.up"
        case "parameter": return "number"
        default: return "function"
        }
    }

    private var graph: some View {
        let columns = levels
        let width: CGFloat = 162, height: CGFloat = 49, columnStride: CGFloat = 211, rowStride: CGFloat = 69
        let widest = (columns.map(\.count).max() ?? 1) - 1
        let across: CGFloat = 184
        var frames: [String: CGRect] = [:]
        for (x, column) in columns.enumerated() {
            for (y, id) in column.enumerated() {
                let centered = CGFloat(y) + CGFloat(widest + 1 - column.count) / 2
                frames[id] = CGRect(x: verticalLayout ? centered * across : CGFloat(x) * columnStride,
                                    y: verticalLayout ? CGFloat(x) * rowStride : centered * rowStride,
                                    width:width, height:height)
            }
        }
        let connections = nodes.flatMap { item in
            sources(item.object("bind")).map { ($0, item.string("id")) }
        } + sources(outputBindings).map { ($0, "outputs") }
        let nodeHeight = height + CGFloat(max(0, (columns.map(\.count).max() ?? 1) - 1)) * rowStride
        let spans = connections.filter { source, target in
            guard let a = frames[source], let b = frames[target] else { return false }
            return b.minX - a.maxX > columnStride
        }
        return ZStack(alignment: .topLeading) {
            Canvas { context, _ in
                for (source, target) in connections {
                    guard let a = frames[source], let b = frames[target] else { continue }
                    let start = verticalLayout ? CGPoint(x:a.midX,y:a.maxY) : CGPoint(x:a.maxX,y:a.midY)
                    let end = verticalLayout ? CGPoint(x:b.midX,y:b.minY) : CGPoint(x:b.minX,y:b.midY)
                    let offset = max(14, (verticalLayout ? end.y-start.y : end.x-start.x) * 0.45)
                    var edge = Path()
                    edge.move(to: start)
                    if verticalLayout {
                        edge.addCurve(to:end,control1:.init(x:start.x,y:start.y+offset),control2:.init(x:end.x,y:end.y-offset))
                    } else if let lane = spans.firstIndex(where: { $0.0 == source && $0.1 == target }) {
                        let y = nodeHeight + 8 + CGFloat(lane) * 11
                        edge.addQuadCurve(to: CGPoint(x: start.x + 24, y: y), control: CGPoint(x: start.x + 14, y: start.y))
                        edge.addLine(to: CGPoint(x: end.x - 24, y: y))
                        edge.addQuadCurve(to: end, control: CGPoint(x: end.x - 14, y: end.y))
                    } else {
                        edge.addCurve(to: end, control1: CGPoint(x: start.x + offset, y: start.y), control2: CGPoint(x: end.x - offset, y: end.y))
                    }
                    context.stroke(edge, with: .color(.secondary.opacity(0.55)), lineWidth: 1.25)
                }
            }
            ForEach(columns.flatMap { $0 }, id: \.self) { id in
                if let frame = frames[id] {
                    Button {
                        editAll = false
                        showCode = false
                        select(id, extend: multiSelect || NSEvent.modifierFlags.contains(.command))
                    } label: {
                        HStack(spacing: 8) {
                            Image(systemName: symbol(id)).foregroundStyle(Color.accentColor)
                            VStack(alignment: .leading, spacing: 3) {
                            Text(title(id)).font(.callout.weight(.semibold)).lineLimit(1)
                            Text(subtitle(id)).font(.caption2).foregroundStyle(.secondary).lineLimit(1)
                            }
                        }.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading).padding(.horizontal, 10)
                            .background((selection == id || group.contains(id)) && !editAll ? Color.accentColor.opacity(0.16) : Color(nsColor: .controlBackgroundColor), in: RoundedRectangle(cornerRadius: 8))
                            .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder((selection == id || group.contains(id)) && !editAll ? Color.accentColor : Color.secondary.opacity(0.25)))
                    }.buttonStyle(.plain).help("选择组件，按住 ⌘ 可多选").accessibilityIdentifier("workflow.node." + id).frame(width: frame.width, height: frame.height).offset(x: frame.minX, y: frame.minY)
                }
            }
        }.frame(width:width + (verticalLayout ? CGFloat(widest) * across : CGFloat(max(0,columns.count-1)) * columnStride),
                height:verticalLayout ? height + CGFloat(max(0,columns.count-1)) * rowStride : nodeHeight + CGFloat(spans.count) * 11)
    }

    private var outputBindings: [String: Any] {
        document.object("outputs").mapValues { ($0 as? [String: Any])?.object("bind") ?? [:] }
    }

    private func sources(_ binds: [String: Any]) -> [String] {
        Array(Set(binds.values.compactMap { ($0 as? [String: Any])?.string("from").split(separator: ".").first.map(String.init) })).sorted()
    }

    private func title(_ id: String) -> String {
        if id == "inputs" { return L("输入") }
        if id == "outputs" { return L("输出") }
        let name = nodes.first { $0.string("id") == id }?.string("title", id) ?? id
        return localizesNodeTitles ? L(name) : name
    }

    private func subtitle(_ id: String) -> String {
        if id == "inputs" || id == "outputs" { return document.object(id).keys.sorted().joined(separator: ", ") }
        let item = nodes.first { $0.string("id") == id } ?? [:]
        if !item.string("draftRole").isEmpty {return "待定义"}
        return item.object("use").isEmpty ? "Python · \(id)" : item.object("use").string("id") + " · " + item.object("use").string("version")
    }

    private func loadText() {
        error = ""
        if editAll { text = workflowJSON(document) }
        else if selection == "inputs" || selection == "outputs" { text = workflowJSON(document.object(selection)) }
        else if showCode { text = node.object("python").string("source") }
        else { text = workflowJSON(node) }
    }

    private func saveText() {
        do {
            var updated = document
            if !editAll && showCode && !node.object("python").isEmpty {
                var step = node
                var python = step.object("python")
                python["source"] = text
                step["python"] = python
                updated["nodes"] = nodes.map { $0.string("id") == selection ? step : $0 }
            } else {
                let value = try workflowObject(text)
                if editAll { updated = value }
                else if selection == "inputs" || selection == "outputs" { updated[selection] = value }
                else { updated["nodes"] = nodes.map { $0.string("id") == selection ? value : $0 } }
            }
            error = ""
            save(updated)
        } catch { self.error = error.localizedDescription }
    }
}
