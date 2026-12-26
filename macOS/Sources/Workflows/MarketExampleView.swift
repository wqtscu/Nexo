import AppKit
import Charts
import SwiftUI

enum MarketExample {
    struct CycleData: Decodable {
        struct Record: Decodable { let row, cycle: Int; let phase: String; let capacity: Double }
        struct Point: Decodable { let cycle: Int; let value: Double }
        struct Exclusion: Decodable { let cycle: Int; let rows: [Int]; let reason: String }
        let filename: String
        let records: [Record]
        let retention: [Point]
        let excluded: [Exclusion]
        let report: String?
    }
    struct RegionData: Decodable {
        struct Region: Decodable { let id: String; let left, top, right, bottom, area: Double }
        let width, height, pixelSize: Double
        let regions: [Region]
    }
    struct CustomData: Decodable {
        struct Table: Decodable {
            let title: String?
            let columns: [String]
            let rows: [[String]]
            var kind: String? = nil

            var scalar: String? {
                guard columns.isEmpty, rows.count == 1, rows[0].count == 1 else { return nil }
                return rows[0][0]
            }

            var exampleValue: String? {
                guard let row = rows.first else { return nil }
                let fields = zip(columns, row).filter { !$0.0.isEmpty && !$0.1.isEmpty }
                if let measured = fields.first(where: { key, value in
                    let words = key.lowercased().split(separator: " ")
                    return Double(value) != nil && !words.contains("id") && !words.contains("index")
                }) ?? fields.first {
                    return measured.0 + " · " + measured.1
                }
                guard let value = row.first, !value.isEmpty else { return nil }
                if let title, !title.isEmpty { return title + " · " + value }
                // Older scalar snapshots carried no unit or port name.
                return (value as NSString).pathExtension.isEmpty || Double(value) != nil ? nil : value
            }
        }
        let inputs: [Table]
        let results: [Table]?

        var exampleValue: String? { results?.lazy.compactMap(\.exampleValue).first }
    }
    case report(CycleData), quality(CycleData), region(RegionData), custom(CustomData)

    init?(_ raw: [String: Any]) {
        guard let kind = raw["kind"] as? String,
              let data = try? JSONSerialization.data(withJSONObject: raw) else { return nil }
        let decoder = JSONDecoder()
        switch kind {
        case "quality", "report":
            guard let cycles = try? decoder.decode(CycleData.self, from: data), !cycles.retention.isEmpty else { return nil }
            self = kind == "report" ? .report(cycles) : .quality(cycles)
        case "region":
            guard let region = try? decoder.decode(RegionData.self, from: data),
                  region.width > 0, region.height > 0, !region.regions.isEmpty else { return nil }
            self = .region(region)
        case "custom":
            guard let custom = try? decoder.decode(CustomData.self, from: data) else { return nil }
            self = .custom(custom)
        default: return nil
        }
    }
}

struct MarketExampleView: View {
    let example: MarketExample
    let compact: Bool
    var localizesContent = false

    var body: some View {
        Group {
            if compact {
                HStack(alignment: .top, spacing: 16) {
                    thumbnail("处理前") { compactInput }
                    Divider().frame(height: 88)
                    thumbnail("处理后") { compactOutput }
                }
                .padding(16)
                .background(Ink.sidebar, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            } else {
                ViewThatFits(in: .horizontal) {
                    HStack(alignment: .top, spacing: 14) {
                        resultPanel.frame(minWidth: 277)
                        inputPanel.frame(minWidth: 277)
                    }
                    VStack(alignment: .leading, spacing: 12) {
                        resultPanel
                        DisclosureGroup(L("样例输入")) { inputContent.padding(.top, 6) }
                            .accessibilityIdentifier("market.example.inputs")
                    }
                }
            }
        }.accessibilityIdentifier("market.example")
    }

    private func thumbnail<Content:View>(_ title:String,@ViewBuilder content:()->Content) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(L(title)).font(.caption.weight(.medium)).foregroundStyle(Ink.muted)
            content().frame(height: 70).frame(maxWidth: .infinity, alignment: .leading)
        }.frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder private var compactInput: some View {
        switch example {
        case .report(let sample),.quality(let sample):
            Chart(sample.records,id:\.row){ row in
                BarMark(x:.value("记录",String(row.row)),y:.value("mAh",row.capacity))
                    .foregroundStyle(row.phase=="charge" ? Ink.accent.opacity(0.6) : Ink.accent)
            }.chartXAxis(.hidden).chartYAxis(.hidden).accessibilityHidden(true)
        case .region(let sample): regionPlot(sample).accessibilityHidden(true)
        case .custom(let sample):
            Text(verbatim: sample.inputs.first?.rows.first?.first ?? L("样例数据")).font(.callout.monospacedDigit()).lineLimit(3).truncationMode(.middle)
        }
    }

    @ViewBuilder private var compactOutput: some View {
        switch example {
        case .report(let sample),.quality(let sample):
            HStack(spacing: 10) {
                if let last = sample.retention.last {
                    VStack(alignment: .leading, spacing: 3) {
                        Text(number(last.value) + "%").font(.title2.weight(.semibold)).monospacedDigit()
                        Text(cycleLabel(last.cycle)).font(.caption).foregroundStyle(Ink.muted)
                    }.fixedSize()
                }
                curve(sample).chartXAxis(.hidden).chartYAxis(.hidden).accessibilityHidden(true)
            }
        case .region(let sample):
            if sample.regions.count == 1, let region = sample.regions.first {
                metric(number(region.area) + " µm²", label: L("区域面积"))
            } else {
                Chart(sample.regions,id:\.id){region in
                    BarMark(x:.value("区域",region.id),y:.value("µm²",region.area)).foregroundStyle(Ink.accent)
                }.chartXAxis(.hidden).chartYAxis(.hidden).accessibilityHidden(true)
            }
        case .custom(let sample):
            Text(verbatim: localized(sample.exampleValue ?? L("试跑查看"))).font(.callout.weight(.medium)).monospacedDigit().lineLimit(3)
        }
    }

    private var inputPanel: some View {
        panel("样例输入", icon: "tray.and.arrow.down") { inputContent }
    }

    @ViewBuilder private var inputContent: some View {
        switch example {
        case .custom(let sample):
            tables(sample.inputs)
        case .report(let sample), .quality(let sample):
            Label(sample.filename, systemImage: "doc.text")
                .font(.callout.weight(.medium)).lineLimit(1).truncationMode(.middle)
            Grid(alignment: .leading, horizontalSpacing: 12, verticalSpacing: 7) {
                GridRow { Text(L("记录号")); Text(L("循环")); Text(L("工步")); Text("mAh") }
                    .font(.caption).foregroundStyle(Ink.muted)
                Divider().gridCellUnsizedAxes(.horizontal)
                ForEach(sample.records, id: \.row) { row in
                    GridRow {
                        Text(String(row.row)).foregroundStyle(Ink.muted)
                        Text(String(row.cycle))
                        Text(row.phase == "charge" ? L("充电") : L("放电"))
                        Text(number(row.capacity)).gridColumnAlignment(.trailing)
                    }
                }
            }.font(.callout.monospacedDigit())
        case .region(let sample):
            Text("\(number(sample.width)) × \(number(sample.height)) px  ·  \(number(sample.pixelSize)) µm/px")
                .font(.callout.monospacedDigit())
            regionPlot(sample).frame(height: 144).frame(maxWidth: .infinity)
            ForEach(sample.regions, id: \.id) { region in
                Label("\(region.id)  ·  \(pixelDimensions(region))", systemImage: "viewfinder")
                    .font(.caption).foregroundStyle(Ink.muted)
            }
        }
    }

    private var resultPanel: some View {
        panel("样例结果", icon: "chart.xyaxis.line") {
            switch example {
            case .custom(let sample):
                if let results = sample.results {
                    let evidence = results.filter { $0.kind == "evidence" }
                    let primary = results.filter { $0.kind != "evidence" }
                    if results.isEmpty || !primary.isEmpty { tables(primary) }
                    if !evidence.isEmpty {
                        DisclosureGroup(L("原始行号")) { tables(evidence).padding(.top, 4) }
                            .font(.callout).accessibilityIdentifier("market.example.rows")
                    }
                }
                else { Text(L("用样例试跑后可查看结果")).font(.callout).foregroundStyle(Ink.muted) }
            case .report(let sample):
                if let last = sample.retention.last {
                    metric(number(last.value) + "%", label: cycleLabel(last.cycle) + " · " + L("容量保持率"))
                }
                curve(sample).frame(height: 100)
                if let file = sample.report {
                    Label(file, systemImage: "tablecells").font(.caption).foregroundStyle(Ink.muted)
                }
            case .quality(let sample):
                metric(String(format: L("完整 %ld 圈"), sample.retention.count), label: L("容量保持率"))
                ForEach(sample.retention, id: \.cycle) { point in
                    HStack {
                        Image(systemName: "checkmark.circle").foregroundStyle(Ink.accent)
                        Text(cycleLabel(point.cycle)); Spacer()
                        Text(number(point.value) + "%").monospacedDigit()
                    }.font(.callout)
                }
                ForEach(sample.excluded, id: \.cycle) { row in
                    Divider()
                    Label(cycleLabel(row.cycle) + " · " + L("已排除"), systemImage: "minus.circle")
                        .font(.callout.weight(.medium))
                    Text(L(row.reason) + " · " + L("记录号") + " " + row.rows.map(String.init).joined(separator: ", "))
                        .font(.caption).foregroundStyle(Ink.muted).fixedSize(horizontal: false, vertical: true)
                }
            case .region(let sample):
                ForEach(sample.regions, id: \.id) { region in
                    metric(number(region.area) + " µm²", label: L("区域面积") + " · " + region.id)
                    let width = (region.right - region.left) * sample.pixelSize
                    let height = (region.bottom - region.top) * sample.pixelSize
                    Label(number(width) + " µm × " + number(height) + " µm", systemImage: "ruler")
                        .font(.callout.monospacedDigit()).foregroundStyle(Ink.muted)
                }
            }
        }
    }

    @ViewBuilder private func tables(_ tables: [MarketExample.CustomData.Table]) -> some View {
        if tables.isEmpty {
            Text(L("暂无可预览的数据")).font(.callout).foregroundStyle(Ink.muted)
        } else {
            VStack(alignment: .leading, spacing: 9) {
                ForEach(Array(tables.enumerated()), id: \.offset) { _, table in
                    if let title = table.title, !title.isEmpty, let value = table.scalar {
                        scalarRow(title: title, value: value, kind: table.kind)
                    } else {
                        if let title = table.title { Text(verbatim: localized(title)).font(.callout.weight(.medium)) }
                        ScrollView(.horizontal) { grid(table) }
                    }
                }
            }
        }
    }

    private func localized(_ text: String) -> String { localizesContent ? L(text) : text }

    @ViewBuilder private func scalarRow(title: String, value: String, kind: String?) -> some View {
        switch kind {
        case "conclusion":
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: localized(title)).font(.caption).foregroundStyle(Ink.muted)
                Text(verbatim: localized(value)).font(.headline)
            }
        case "comparisonCondition", "warning":
            VStack(alignment: .leading, spacing: 3) {
                Label(localized(title), systemImage: "exclamationmark.triangle").font(.caption.weight(.medium))
                Text(verbatim: kind == "comparisonCondition" ? MarketRunPreview.comparisonConditions(value) : localized(value))
                    .font(.callout)
            }
        default:
            LabeledContent {
                Text(verbatim: localized(value)).fontWeight(.medium).monospacedDigit()
                    .multilineTextAlignment(.trailing).textSelection(.enabled)
            } label: {
                Text(verbatim: localized(title))
            }.font(.callout)
        }
    }

    private func grid(_ table: MarketExample.CustomData.Table) -> some View {
        Grid(alignment: .leading, horizontalSpacing: 8, verticalSpacing: 5) {
            if !table.columns.isEmpty {
                GridRow {
                    ForEach(Array(table.columns.enumerated()), id: \.offset) { _, value in
                        Text(verbatim: localized(value))
                    }
                }.font(.caption).foregroundStyle(Ink.muted)
            }
            ForEach(Array(table.rows.enumerated()), id: \.offset) { _, row in
                GridRow {
                    ForEach(Array(row.enumerated()), id: \.offset) { _, value in
                        Text(verbatim: value)
                    }
                }
            }
        }.font(.callout.monospacedDigit())
    }

    private func panel<Content: View>(_ title: String, icon: String, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 13) {
            Label(L(title), systemImage: icon).font(.subheadline.weight(.semibold)).foregroundStyle(Ink.text)
            content()
        }.padding(14).frame(maxWidth: .infinity, alignment: .topLeading)
            .background(Ink.sidebar, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    }

    private func metric(_ value: String, label: String) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(value).font(.system(size: 28, weight: .semibold)).monospacedDigit()
            Text(label).font(.caption).foregroundStyle(Ink.muted)
        }
    }

    private func curve(_ sample: MarketExample.CycleData) -> some View {
        Chart(sample.retention, id: \.cycle) { point in
            LineMark(x: .value(L("循环"), point.cycle), y: .value(L("容量保持率"), point.value))
            PointMark(x: .value(L("循环"), point.cycle), y: .value(L("容量保持率"), point.value))
                .symbolSize(28)
        }.foregroundStyle(Ink.accent)
            .chartXScale(domain: .automatic(includesZero: false), range: .plotDimension(padding: 18))
            .chartYScale(domain: 0...max(101, (sample.retention.map(\.value).max() ?? 100) * 1.05))
            .chartXAxis {
                AxisMarks(values: sample.retention.map(\.cycle)) { value in
                    AxisTick()
                    AxisValueLabel { if let cycle = value.as(Int.self) { Text(cycleLabel(cycle)) } }
                }
            }.chartYAxis {
                AxisMarks(position: .leading, values: .automatic(desiredCount: 3)) { value in
                    AxisGridLine()
                    AxisValueLabel { if let percent = value.as(Double.self) { Text(number(percent) + "%") } }
                }
            }
    }

    private func regionPlot(_ sample: MarketExample.RegionData) -> some View {
        Canvas { context, size in
            let scale = min(size.width / sample.width, size.height / sample.height)
            let page = CGRect(x: (size.width - sample.width * scale) / 2, y: 0,
                              width: sample.width * scale, height: sample.height * scale)
            context.fill(Path(page), with: .color(Ink.soft))
            var grid = Path()
            for i in 0...10 {
                let x = page.minX + page.width * CGFloat(i) / 10
                let y = page.minY + page.height * CGFloat(i) / 10
                grid.move(to: CGPoint(x: x, y: page.minY)); grid.addLine(to: CGPoint(x: x, y: page.maxY))
                grid.move(to: CGPoint(x: page.minX, y: y)); grid.addLine(to: CGPoint(x: page.maxX, y: y))
            }
            context.stroke(grid, with: .color(Ink.accent.opacity(0.2)), lineWidth: 0.6)
            for region in sample.regions {
                let rect = CGRect(x: page.minX + region.left * scale, y: page.minY + region.top * scale,
                                  width: (region.right - region.left) * scale, height: (region.bottom - region.top) * scale)
                context.fill(Path(rect), with: .color(Ink.accent.opacity(0.4)))
                context.stroke(Path(rect), with: .color(Ink.accent), lineWidth: 2)
            }
        }.accessibilityLabel(L("像素选区"))
    }

    private func cycleLabel(_ cycle: Int) -> String { String(format: L("第 %ld 圈"), cycle) }
    private func number(_ value: Double) -> String { value.formatted(.number.precision(.fractionLength(0...2))) }
    private func pixelDimensions(_ region: MarketExample.RegionData.Region) -> String {
        number(region.right - region.left) + " × " + number(region.bottom - region.top) + " px"
    }
}

struct MarketListingPreview: View {
    @EnvironmentObject private var model: WorkspaceModel
    let item: MarketListing
    let compact: Bool
    @State private var before: NSImage?
    @State private var after: NSImage?
    @State private var example=false
    @State private var expanded=false

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            // A real output and a teaching example are distinct. Only replace
            // the compact sample itself when the user opens its underlying rows.
            if let after, !example || item.example == nil {
                Text(L(example ? "样例结果" : "最近一次运行的结果"))
                    .font(.callout.weight(.medium)).foregroundStyle(Ink.muted)
                visuals(after)
            }
            if let sample = item.example {
                DisclosureGroup(L("样例数据"), isExpanded: $expanded) {
                    MarketExampleView(example: sample, compact: false, localizesContent: item.official)
                        .padding(.top, 10)
                }.accessibilityIdentifier("market.example.details")
                if !expanded && (example || after == nil) {
                    if let after { visuals(after) }
                    else { MarketExampleView(example: sample, compact: compact, localizesContent: item.official) }
                }
            }
        }
        .task(id:[item.id,String(item.installed)]) {
            before = nil
            after = nil
            example = false
            guard item.installed,
                  !item.raw.object("capability").object("outputs").isEmpty,
                  let value=try? await model.call("marketVisual",["ref":item.ref],timeout:15),
                  let data=Data(base64Encoded:value.string("image")),
                  let image=NSImage(data:data),!Task.isCancelled else{return}
            example=value["example"] as? Bool == true
            if value["split"] as? Bool == true,let plate=image.cgImage(forProposedRect:nil,context:nil,hints:nil),
               plate.width>27,plate.height>51,(plate.width-27).isMultiple(of:2) {
                let panel=(plate.width-27)/2
                before=plate.cropping(to:CGRect(x:9,y:30,width:panel,height:plate.height-51)).map{NSImage(cgImage:$0,size:.zero)}
                after=plate.cropping(to:CGRect(x:panel+18,y:30,width:panel,height:plate.height-51)).map{NSImage(cgImage:$0,size:.zero)}
            } else {after=image}
        }
    }

    private func visuals(_ result: NSImage) -> some View {
        HStack(alignment: .top, spacing: 12) {
            if let before { visual(before, "处理前") }
            visual(result, "处理后")
        }
    }

    private func visual(_ image:NSImage,_ label:String) -> some View {
        VStack(alignment:.leading,spacing:4) {
            Text(L(label)).font(.caption.weight(.medium)).foregroundStyle(Ink.muted)
            Image(nsImage:image).resizable().scaledToFit()
                .frame(maxWidth:.infinity,maxHeight:compact ? 190 : 320)
                .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous)).accessibilityLabel(item.title + " · " + L(label))
        }
    }
}
