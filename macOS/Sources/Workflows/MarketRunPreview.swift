import SwiftUI
import CoreFoundation

/// Displays the bounded output summary stored with an actual run or record.
struct MarketRunPreview: View {
    let outputs: [String:Any]
    let inputs: [String:Any]
    let workflow: [String:Any]
    var resultCard: [String:Any] = [:]
    var openSource: ((String) -> Void)? = nil
    var originalMessage = ""
    var receipt = ""
    var showsDetails = true
    var showsCompactSummary = true
    // A chat card puts this control in its header. Standalone previews retain
    // their own disclosure and archived evidence retains its independent controls.
    var externalDetails: Bool? = nil
    @State private var detailsExpanded = false

    private var isCycling: Bool {
        ["nexo/battery-cycling","nexo/battery-cycling-report","nexo/neware-cycling"].contains(workflow.string("id"))
    }
    private var isRegion: Bool { workflow.string("id") == "nexo/image-region-areas" }
    private var ports: [String] {
        let first = isCycling ? ["retention","excluded","report"] : []
        return first.filter {outputs[$0] != nil} + outputs.keys.filter{!first.contains($0)}.sorted()
    }
    private var fields: [[String:Any]] { resultCard.objects("fields") }
    // A comparison is easiest to check with the cited page and rows side by side.
    // Keep unanchored inputs (e.g. binary archives) in the disclosure.
    private var directSources: [[String:Any]] {
        showsDetails ? Self.directSources(in:resultCard) : []
    }
    // The page can come from a run parameter. Only the evidence reader has the
    // verified parameter value. Never infer a page number from a filename.
    static func directSources(in resultCard:[String:Any]) -> [[String:Any]] {
        let sources = resultCard.objects("sources")
        let pages = sources.filter { $0.int("page") > 0 || !$0.string("pageInput").trimmingCharacters(in:.whitespacesAndNewlines).isEmpty }
        let tables = sources.filter { !(($0["rows"] as? [Int]) ?? []).isEmpty }
        guard let page = pages.first, let table = tables.first else { return [] }
        return [page, table]
    }
    private var comparison: Bool {
        let labels = Set(fields.map { $0.string("label") })
        return labels.isSuperset(of:["对照结论","实验保持率","论文保持率"]) &&
            (workflow.string("id") == "nexo/compare-cycling-conditions" || outputs.object("comparison")["lab_retention"] != nil)
    }
    private var headlineFields: [[String:Any]] {
        let labels = ["对照结论","实验保持率","论文保持率"]
        let regular = fields.filter { $0.string("kind") != "warning" }
        return comparison ? labels.compactMap { label in regular.first { $0.string("label") == label } } : Array(regular.prefix(3))
    }
    private var primaryPorts: [String] {
        if isCycling, outputs["retention"] != nil { return ["retention","excluded"].filter { outputs[$0] != nil } }
        if isRegion, outputs["areas"] != nil { return ["areas"] }
        if outputs.object("summary")["candidate_count"] != nil { return ["summary"] }
        // File names are useful when the file itself is the deliverable.
        let values = ports.filter { outputs.object($0)["file"] == nil && outputs.object($0)["available"] as? Bool != true }
        return Array((values.isEmpty ? ports : values).prefix(3))
    }

    var body: some View {
        VStack(alignment:.leading,spacing:9) {
            if fields.isEmpty {
                if showsCompactSummary, let summary = Self.compactSummary(["preview":outputs]) {
                    Text(verbatim:summary).font(.callout.weight(.medium)).fixedSize(horizontal:false,vertical:true)
                }
            } else {
                if comparison, let verdict = headlineFields.first {
                    Text(Self.display(verdict)).font(.headline)
                    ViewThatFits(in:.horizontal) {
                        HStack(alignment:.top,spacing:28) { retentionMetrics }
                        VStack(alignment:.leading,spacing:7) { retentionMetrics }
                    }
                } else {
                    ForEach(Array(headlineFields.enumerated()),id:\.offset) { _,field in
                        fieldRow(field)
                    }
                }
                ForEach(Array(fields.filter { $0.string("kind") == "warning" }.enumerated()),id:\.offset) { _,field in
                    let value = Self.display(field)
                    let text = comparison ? Self.comparisonConditions(value) : value
                    Label {
                        Text(L(field.string("label")) + " · " + text)
                    } icon: { Image(systemName:"exclamationmark.triangle").foregroundStyle(.orange) }
                    .font(.callout).fixedSize(horizontal:false,vertical:true)
                }
                if comparison, let field = fields.first(where:{ $0.string("label") == "排除的循环数" }),
                   let count = field["value"] as? Int, count > 0 {
                    Text(String(format:L("排除 %ld 圈"),count)).font(.caption).foregroundStyle(Ink.muted)
                }
            }
            if !showsDetails, let openSource, !resultCard.objects("sources").isEmpty {
                Menu(L("支持证据")) { evidenceLinks(openSource) }.fixedSize()
            }
            if let openSource, !directSources.isEmpty {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 14) { quickLinks(openSource) }.fixedSize()
                    VStack(alignment: .leading, spacing: 6) { quickLinks(openSource) }
                }
                .font(.callout.weight(.medium))
            }
            if showsDetails, !outputs.isEmpty || !inputs.isEmpty || !fields.isEmpty || !originalMessage.isEmpty || !receipt.isEmpty || !resultCard.objects("sources").isEmpty {
                if externalDetails == nil {
                    Button { detailsExpanded.toggle() } label: {
                        HStack(spacing:5) {
                            Image(systemName:detailsExpanded ? "chevron.down" : "chevron.right").accessibilityHidden(true)
                            Text(L("运行详情"))
                        }.frame(minHeight:22).contentShape(Rectangle())
                    }.buttonStyle(.plain).font(.caption).foregroundStyle(Ink.muted)
                        .accessibilityValue(L(detailsExpanded ? "已展开" : "已收起"))
                        .accessibilityIdentifier("market.result.details")
                }
                if externalDetails ?? detailsExpanded { runDetails }
            }
        }.frame(maxWidth:.infinity,alignment:.leading)
            .textSelection(.enabled).accessibilityIdentifier("market.run.preview")
    }

    @ViewBuilder private var retentionMetrics: some View {
        ForEach(Array(headlineFields.dropFirst().enumerated()),id:\.offset) { _,field in
            VStack(alignment:.leading,spacing:2) {
                Text(L(field.string("label"))).font(.caption).foregroundStyle(Ink.muted)
                Text(Self.display(field)).font(.title3.weight(.semibold).monospacedDigit())
            }.fixedSize(horizontal:true,vertical:false).accessibilityElement(children:.combine)
        }
    }

    private func fieldRow(_ field:[String:Any]) -> some View {
        LabeledContent(L(field.string("label")),value:Self.display(field)).font(.callout.monospacedDigit())
    }

    @ViewBuilder var runDetails: some View {
        VStack(alignment:.leading,spacing:7) {
            if showsDetails,let openSource,!remainingSources.isEmpty {
                ViewThatFits(in:.horizontal) {
                    HStack(spacing:14) { evidenceLinks(openSource) }
                    VStack(alignment:.leading,spacing:5) { evidenceLinks(openSource) }
                }
            }
            let primaryCount = headlineFields.count
            let regular = fields.filter { $0.string("kind") != "warning" }
            let other = comparison ? regular.filter { !["对照结论","实验保持率","论文保持率"].contains($0.string("label")) } : Array(regular.dropFirst(primaryCount))
            ForEach(Array(other.enumerated()),id:\.offset) { _,field in fieldRow(field) }
            if !resultCard.string("note").isEmpty { Text(L(resultCard.string("note"))).font(.caption) }
            if fields.isEmpty {
                ForEach(primaryPorts,id:\.self) { port in
                    if let value = outputs[port] { output(port,value) }
                }
            }
            ForEach(inputs.keys.sorted(),id:\.self) { key in
                let name = inputs.object(key).string("name")
                if !name.isEmpty { Label(name,systemImage:"doc").font(.caption) }
            }
            if !outputs.isEmpty {
                DisclosureGroup(L("输出摘要")) {
                    if let data = try? JSONSerialization.data(withJSONObject:outputs, options:[.prettyPrinted,.sortedKeys,.withoutEscapingSlashes]) {
                        Text(verbatim:String(decoding:data,as:UTF8.self)).font(.caption.monospaced())
                            .frame(maxWidth:.infinity,alignment:.leading)
                    }
                }
            }
            if !originalMessage.isEmpty {
                DisclosureGroup(L("原始消息")) { MarkdownReply(text:originalMessage).padding(.top,3) }
            }
            if !receipt.isEmpty { Text(String(format:L("运行记录 %@"),receipt)).font(.caption.monospacedDigit()) }
        }.frame(maxWidth:.infinity,alignment:.leading).padding(.vertical,4).foregroundStyle(Ink.muted)
    }

    private static func display(_ field:[String:Any]) -> String {
        guard let value = scalar(field["value"]), !value.isEmpty else { return L("未提供") }
        let unit = field.string("unit")
        return L(value) + (unit.isEmpty ? "" : unit == "%" ? "%" : " " + unit)
    }

    // These labels are also used verbatim on the comparison's PDF evidence page.
    nonisolated private static let conditionLabels:[String:(String,String)] = [
        "Cell":("电池构型",""), "Voltage reference":("电压参照",""), "Lower voltage (V)":("截止电压下限","V"),
        "Upper voltage (V)":("截止电压上限","V"), "Current (mA/g)":("质量比电流","mA/g"), "Mass basis":("归一化质量基准",""),
        "Temperature (C)":("测试温度","°C"), "Protocol":("循环程序",""), "Baseline cycle":("基准圈",""),
        "Comparison cycle":("对照圈数",""), "Discharge retention (%)":("放电容量保持率","%")
    ]
    nonisolated static func comparisonConditions(_ value:String) -> String {
        value.components(separatedBy:" · ").map { item in
            let parts = item.components(separatedBy:"  ")
            guard let first = parts.first, let (label,unit) = conditionLabels[first] else { return item }
            guard parts.count == 2 else { return parts.count == 1 ? L(label) + (unit.isEmpty ? "" : " (" + unit + ")") : item }
            let observations = parts[1].components(separatedBy:" / ")
            if !unit.isEmpty, observations.count == 2, observations.allSatisfy({ Double($0) != nil }) {
                return L(label) + "  " + observations.map { $0 + (unit == "%" ? "%" : " " + unit) }.joined(separator:" / ")
            }
            return L(label) + "  " + parts[1]
        }.joined(separator:" · ")
    }

    static func compactSummary(_ result:[String:Any]) -> String? {
        let fields = result.object("resultCard").objects("fields")
        if !fields.isEmpty {
            let regular = fields.filter { $0.string("kind") != "warning" }
            let visible = Array((regular.isEmpty ? fields : regular).prefix(3))
            return visible.map { item in
                let label = item.string("label")
                return label == "对照结论" ? display(item) : L(label) + " " + display(item)
            }.joined(separator:" · ")
        }
        let outputs = result.object("preview")
        if let complete = outputs.object("retention")["count"] as? Int, let excluded = outputs.object("excluded")["count"] as? Int {
            return String(format:L("%ld 个完整循环 · %ld 个排除循环"),complete,excluded)
        }
        let stem = outputs.object("summary")
        if let atoms = stem["candidate_count"] as? Int {
            if stem.string("display_source") == "raw_pixels" {
                let label = stem.string("display") == "gold" ? L("原始像素暖金映射") : L("原始像素灰度图")
                return label + " · \(stem.int("width_px")) × \(stem.int("height_px")) px"
            }
            let count = String(format:L("%ld 个候选原子列"),atoms)
            guard stem.string("display") == "principal" else {return count}
            let row = stem.object("principal_row")
            guard !row.isEmpty else {return count + " · " + L("主条纹方向证据不足")}
            return count + " · " + String(format:L("主条纹 %.2f° · %ld/%ld 分区支持"),row.double("angle_deg"),row.int("supporting_tiles"),row.int("examined_tiles"))
        }
        if outputs.object("areas").int("count") == 1, let row = outputs.object("areas").objects("rows").first,
           let area = scalar(row["area_um2"]) { return String(format:L("区域面积 %@ µm²"),area) }
        for port in outputs.keys.sorted() {
            if let scalar = scalar(outputs[port]) { return name(port) + " · " + scalar }
        }
        for port in outputs.keys.sorted() {
            let output = outputs.object(port)
            if let count = output["count"] as? Int, output["rows"] != nil {
                return name(port) + " · " + String(format:L("%ld 条"),count)
            }
            if let file = output["file"] as? String { return file }
            if let field = output.keys.sorted().first(where:{ $0 != "available" && scalar(output[$0]) != nil }),
               let value = scalar(output[field]) { return name(field) + " · " + value }
        }
        return outputs.isEmpty ? nil : String(format:L("已生成 %ld 项输出"),outputs.count)
    }

    private var remainingSources: [[String:Any]] {
        let shown = Set(directSources.map { $0.string("input") })
        return resultCard.objects("sources").filter { !shown.contains($0.string("input")) }
    }

    @ViewBuilder private func quickLinks(_ open: @escaping (String) -> Void) -> some View {
        ForEach(Array(directSources.enumerated()), id: \.offset) { _, source in
            let page = source.int("page")
            let label = L(source.string("label"))
            Button { open(source.string("input")) } label: {
                HStack(spacing: 6) {
                    Image(systemName: page > 0 || !source.string("pageInput").isEmpty ? "doc.text.magnifyingglass" : "tablecells")
                    Text(verbatim: label)
                    if page > 0 {
                        Text(String(format: L("第 %ld 页"), page)).font(.caption)
                    }
                }
                .padding(.horizontal, 10).padding(.vertical, 6)
                .foregroundStyle(Ink.accent)
                .background(Ink.accent.opacity(0.075), in: RoundedRectangle(cornerRadius: 7))
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("market.evidence." + source.string("input"))
        }
    }

    @ViewBuilder private func evidenceLinks(_ open: @escaping (String) -> Void) -> some View {
        ForEach(Array(remainingSources.enumerated()),id:\.offset) { _,source in
            Button { open(source.string("input")) } label: {
                Label(L(source.string("label")),systemImage:"doc.text.magnifyingglass")
            }.buttonStyle(.link).accessibilityIdentifier("market.evidence." + source.string("input"))
        }
    }

    // summarize() retains two leading rows and the last row of larger outputs.
    // Show only those observations and keep their original group/cycle labels.
    @ViewBuilder private func output(_ port:String,_ value:Any)->some View {
        let obj=value as? [String:Any] ?? [:]
        if port=="summary",let count=obj["candidate_count"] as? Int {
            Text(String(format:L("%ld 个候选原子列"),count)).font(.headline)
            let main = obj.object("principal_row")
            let rows = ["principal","gray","gold"].contains(obj.string("display")) ? (main.isEmpty ? [] : [main]) : obj.objects("lattice_rows")
            Text(L("条纹方向是二维投影。同一晶格可产生多个反射，不能据此判定晶粒或物相数量。")).font(.caption).foregroundStyle(Ink.muted)
            if !rows.isEmpty {
                Text(L("图像平面内的晶格条纹取向")).font(.caption).foregroundStyle(Ink.muted)
                ScrollView(.horizontal) {
                    HStack(spacing:8) {
                        ForEach(Array(rows.enumerated()),id:\.offset) { _,row in
                            if let degrees = row["angle_deg"] as? NSNumber {
                                let spacing = Self.scalar(row["spacing_nm"]).map { $0 + " nm" }
                                    ?? Self.scalar(row["spacing_px"]).map { $0 + " px" }
                                Text([String(format:"%.2f°",degrees.doubleValue),spacing].compactMap{$0}.joined(separator:" · "))
                                    .font(.caption.monospacedDigit()).fixedSize()
                            }
                        }
                    }
                }
            }
        } else if let file=obj["file"] as? String {
            Label(file,systemImage:"doc.text").font(.callout)
        } else if let count=obj["count"] as? Int, Set(obj.keys).isSubset(of:["count","rows","last"]) {
            let rows=(obj["rows"] as? [Any] ?? []) + (obj["last"].map { [$0] } ?? [])
            if isCycling, port=="retention" || port=="excluded" {
                Text(String(format:L(port=="retention" ? "完整 %ld 圈":"排除 %ld 圈"),count))
                    .font(.headline)
                ForEach(Array(rows.enumerated()),id:\.offset){ _,value in
                    if let row=value as? [String:Any],let cycle=row["cycle_index"] as? Int {
                        VStack(alignment:.leading,spacing:3){
                            HStack(spacing:10){
                                Text(String(format:L("第 %ld 圈"),cycle))
                                if let value=Self.scalar(row["retention_percent"]) {
                                    Text("放电容量保持率 "+value+"%").fontWeight(.semibold)
                                }
                                if let name=row["cell_id"] as? String, !name.isEmpty {
                                    Text(name).font(.caption).foregroundStyle(Ink.muted)
                                }
                            }
                            if let reference=row["reference_cycle"] as? Int, let cap=Self.scalar(row["discharge_capacity_mAh"]) {
                                Text("放电容量 \(cap) mAh · 相对同一电芯第 \(reference) 圈（100%）").font(.caption).foregroundStyle(Ink.muted)
                            }
                            if port=="excluded" {
                                let ids=row["source_rows"] as? [Int] ?? []
                                let source=ids.isEmpty ? "" : L("记录号")+" "+ids.map(String.init).joined(separator:", ")
                                Text([L(row.string("reason")),source].filter{!$0.isEmpty}.joined(separator:" · "))
                                    .font(.caption).foregroundStyle(Ink.muted)
                            }
                        }.monospacedDigit()
                    }
                }
            } else if isRegion,port=="areas" {
                Text(L("区域面积")).font(.headline)
                if count == 0 { Text(String(format:L("%ld 条"),count)).font(.callout) }
                ForEach(Array(rows.enumerated()),id:\.offset){ _,value in
                    if let row=value as? [String:Any],let area=Self.scalar(row["area_um2"]) {
                        Text([row.string("image_id"),row.string("id"),area+" µm²"].filter{!$0.isEmpty}.joined(separator:" · "))
                            .font(.callout.monospacedDigit())
                    }
                }
            } else {
                Text(Self.name(port)+" · "+String(format:L("%ld 条"),count)).font(.headline)
                genericRows(rows)
            }
            if rows.count < count {
                Text(String(format:L("已显示 %ld / %ld 条"),rows.count,count)).font(.caption).foregroundStyle(Ink.muted)
            }
        } else if let text=Self.scalar(value) {
            LabeledContent(Self.name(port),value:text).font(.callout)
        } else if !obj.isEmpty, obj["available"] as? Bool != true {
            Text(Self.name(port)).font(.headline)
            genericRows([obj])
        } else {
            Text(Self.name(port)+" · "+L("暂无可预览的数据")).font(.caption).foregroundStyle(Ink.muted)
        }
    }

    @ViewBuilder private func genericRows(_ rows:[Any])->some View {
        let fields=rows.compactMap{$0 as? [String:Any]}.reduce(into:Set<String>()){ keys,row in
            keys.formUnion(row.keys.filter{Self.scalar(row[$0]) != nil})
        }.sorted().prefix(4)
        if !fields.isEmpty {
            ScrollView(.horizontal) {
                Grid(alignment:.leading,horizontalSpacing:14,verticalSpacing:5) {
                    GridRow {ForEach(Array(fields),id:\.self){Text(Self.name($0))}}
                        .font(.caption).foregroundStyle(Ink.muted)
                    ForEach(Array(rows.enumerated()),id:\.offset){_,value in
                        let row=value as? [String:Any] ?? [:]
                        GridRow {ForEach(Array(fields),id:\.self){Text(Self.scalar(row[$0]) ?? "—")}}
                    }
                }.font(.callout.monospacedDigit())
            }
        } else {
            ForEach(Array(rows.enumerated()),id:\.offset){_,value in
                if let text=Self.scalar(value) {Text(verbatim:text).font(.callout.monospacedDigit())}
            }
        }
    }
    private static func name(_ field:String)->String {field.replacingOccurrences(of:"_",with:" ")}
    private static func scalar(_ raw:Any?)->String? {
        if let value=raw as? String {return value}
        guard let value=raw as? NSNumber else{return nil}
        if CFGetTypeID(value)==CFBooleanGetTypeID() {return value.boolValue ? L("是") : L("否")}
        return value.stringValue
    }
}
