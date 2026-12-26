import SwiftUI

// An isolated calculation carries named results, not a fixed pair of series.
// The original source stays selectable as one string, with visual wrapping only.
struct IsolatedEvidence: View {
    let receipt:[String:Any]
    @State private var expanded:Bool
    @State private var codeExpanded:Bool
    @State private var reviewExpanded:Bool

    init(receipt:[String:Any], expanded:Bool = false, codeExpanded:Bool = false, reviewExpanded:Bool = false) {
        self.receipt = receipt
        _expanded = State(initialValue:expanded)
        _codeExpanded = State(initialValue:codeExpanded)
        _reviewExpanded = State(initialValue:reviewExpanded)
    }

    var summary:String {
        L("计算依据")+" · "+String(format:L("%ld 行"),receipt.int("rows"))
    }

    var results:[String] {
        let values = receipt.object("scalars")
        let bindings = receipt.object("bindings")
        let keys = Set(values.keys).union(bindings.values.compactMap { $0 as? String })
        return keys.sorted().map { key in
            let fields = bindings.keys.filter { bindings.string($0) == key }.sorted()
            let names = fields.isEmpty || fields == [key] ? key : fields.joined(separator:", ")+" → "+key
            let number = values[key] as? NSNumber
            let value = number?.doubleValue.isFinite == true ? number?.stringValue : nil
            return names+" = "+(value ?? "—")
        }
    }

    var body:some View {
        DisclosureGroup(isExpanded:$expanded) {
            if expanded {
                VStack(alignment:.leading,spacing:10) {
                    section(L("方法"),receipt.string("steps"))
                    section(L("输入"),receipt.string("filename"))
                    let model = receipt.string("model")
                    let attempts = L("尝试次数")+" "+String(receipt.int("attempts"))
                    literal([model.isEmpty ? "" : L("模型")+" "+model,attempts].filter{!$0.isEmpty}.joined(separator:" · "))
                        .foregroundStyle(Ink.muted)
                    let heading = receipt.object("bindings").isEmpty ? L("指标"):L("字段")+" → "+L("指标")
                    section(heading,results.joined(separator:"\n"))
                    if !receipt.string("review").isEmpty {
                        DisclosureGroup(isExpanded:$reviewExpanded) {
                            if reviewExpanded {
                                literal(receipt.string("review")).padding(.top,4)
                            }
                        } label: {
                            Text(verbatim:L("模型复核意见")).fontWeight(.medium)
                        }.accessibilityIdentifier("chat.isolated.review")
                    }
                    if !receipt.string("code").isEmpty {
                        DisclosureGroup(isExpanded:$codeExpanded) {
                            if codeExpanded {
                                literal(receipt.string("code")).font(.caption.monospaced())
                                    .padding(.top,4).accessibilityIdentifier("chat.isolated.source")
                            }
                        } label: {
                            Text(verbatim:"Python · "+L("代码")).fontWeight(.medium)
                        }.accessibilityIdentifier("chat.isolated.code")
                    }
                    if !receipt.string("sha256").isEmpty {
                        literal("SHA-256 "+receipt.string("sha256")).font(.caption.monospaced()).foregroundStyle(Ink.muted)
                    }
                }
                .padding(.vertical,6).foregroundStyle(Ink.text)
            }
        } label: {
            Text(verbatim:summary).foregroundStyle(Ink.muted)
        }
        .font(.caption).tint(Ink.muted).frame(minWidth:0,maxWidth:640,alignment:.leading)
        .accessibilityIdentifier("chat.isolated.details")
    }

    private func literal(_ text:String) -> some View {
        Text(verbatim:text).lineLimit(nil).lineSpacing(3)
            .fixedSize(horizontal:false,vertical:true)
            .frame(minWidth:0,maxWidth:.infinity,alignment:.leading).textSelection(.enabled)
    }

    @ViewBuilder private func section(_ title:String,_ text:String) -> some View {
        if !text.isEmpty {
            VStack(alignment:.leading,spacing:3) {
                Text(verbatim:title).fontWeight(.semibold)
                literal(text).monospacedDigit()
            }
        }
    }
}

// Preserve the receipt's numbers. Only the drawing coordinates are scaled.
struct ScientificComparison {
    struct Reading {
        let label:String
        let value:Double?
        let display:String

        init(_ label:String, _ raw:Any?, missing:String = "—") {
            self.label = label
            if let number = raw as? NSNumber, number.doubleValue.isFinite {
                value = number.doubleValue
                display = number.doubleValue == 0 ? "0" : String(format:"%.6g",number.doubleValue)
            } else {
                value = nil
                display = missing
            }
        }
    }

    let title:String
    let metric:String
    let readings:[Reading]

    init(_ receipt:[String:Any]) {
        let plan = receipt.object("plan")
        title = plan.string("y")
        if receipt.string("method",plan.string("method")) == "stratified" {
            metric = L("均值差")+" · B − A"
            let unsupported = (receipt["sharedStrata"] as? NSNumber)?.intValue == 0
            readings = [
                Reading(L("总体"),receipt.object("overall")["difference"]),
                Reading(L("共同层等权"),unsupported ? nil:receipt["equalWeightDifference"],
                        missing:unsupported ? L("无共同层"):"—")
            ]
        } else if receipt.string("method") == "paired" {
            metric = L("均值差")+" · B − A"
            readings = [Reading(L("每对等权"),receipt["difference"]),
                        Reading(L("每个单元等权"),receipt["equalUnitDifference"])]
        } else if receipt.string("method") == "coincidence" {
            metric = L("场次数")
            readings = [Reading(L("出现高值"),receipt["highOccasions"]),
                        Reading(L("达到同步阈值"),receipt["sharedOccasions"])]
        } else {
            metric = "RMSE · "+L("越低越好")
            readings = [Reading(L("留出验证"),receipt.object("validation")["rmse"]),
                        Reading(L("训练均值基线"),receipt.object("baseline")["rmse"])]
        }
    }

    // Include zero for either sign. Normalize first to avoid overflow for opposite extremes.
    func position(_ x:Double) -> CGFloat {
        let values = readings.compactMap(\.value)
        let scale = values.map{abs($0)}.max() ?? 0
        guard scale > 0 else {return 0.5}
        let low = min(0,values.min() ?? 0)/scale
        let high = max(0,values.max() ?? 0)/scale
        return CGFloat(min(1,max(0,(x/scale-low)/(high-low))))
    }
}

struct ScientificEvidence: View {
    let receipt:[String:Any]
    private let chart:ScientificComparison
    @State private var expanded:Bool

    init(receipt:[String:Any], expanded:Bool = false) {
        self.receipt = receipt
        chart = ScientificComparison(receipt)
        _expanded = State(initialValue:expanded)
    }

    var body:some View {
        VStack(alignment:.leading,spacing:10) {
            HStack(alignment:.firstTextBaseline,spacing:12) {
                Text(verbatim:chart.title).font(.callout.weight(.semibold)).fixedSize(horizontal:false,vertical:true)
                Spacer(minLength:0)
                Text(verbatim:chart.metric).font(.caption).foregroundStyle(Ink.muted).layoutPriority(1)
            }
            ViewThatFits(in:.horizontal) {
                Grid(alignment:.leading,horizontalSpacing:14,verticalSpacing:9) {
                    ForEach(chart.readings.indices,id:\.self) { index in
                        GridRow {
                            Text(verbatim:chart.readings[index].label).fixedSize()
                            track(index).frame(minWidth:110)
                            value(index).fixedSize().gridColumnAlignment(.trailing)
                        }
                    }
                }
                VStack(spacing:9) {
                    ForEach(chart.readings.indices,id:\.self) { index in
                        VStack(spacing:2) {
                            HStack(alignment:.firstTextBaseline,spacing:10) {
                                Text(verbatim:chart.readings[index].label)
                                Spacer(minLength:0)
                                value(index).multilineTextAlignment(.trailing)
                            }
                            track(index)
                        }
                    }
                }
            }.font(.callout)
            DisclosureGroup(isExpanded:$expanded) {
                if expanded {
                    VStack(alignment:.leading,spacing:12) {
                        ForEach(Array(ScientificDetails(receipt).sections.enumerated()),id:\.offset) { _, section in
                            VStack(alignment:.leading,spacing:4) {
                                Text(verbatim:section.title).fontWeight(.semibold)
                                Text(verbatim:section.lines.joined(separator:"\n"))
                                    .lineSpacing(3).foregroundStyle(Ink.muted).monospacedDigit()
                            }.fixedSize(horizontal:false,vertical:true)
                        }
                    }.frame(maxWidth:.infinity,alignment:.leading).padding(.top,8).textSelection(.enabled)
                }
            } label: {
                Label(L("计算依据"),systemImage:"function").foregroundStyle(Ink.muted)
            }.font(.caption).tint(Ink.muted).accessibilityIdentifier("chat.science.details")
        }
        .foregroundStyle(Ink.text).padding(.vertical,6)
        .frame(maxWidth:640,alignment:.leading).accessibilityIdentifier("chat.science")
    }

    private func value(_ index:Int) -> some View {
        let point = chart.readings[index]
        return Text(verbatim:point.display).fontWeight(.medium).monospacedDigit()
            .foregroundStyle(point.value == nil ? Ink.muted:Ink.text).textSelection(.enabled)
    }

    private func track(_ index:Int) -> some View {
        let reading = chart.readings[index]
        let color = index == 0 ? Ink.text:Ink.accent
        return GeometryReader { proxy in
            if let number = reading.value {
                let width = max(0,proxy.size.width-10)
                let zero = 5 + width * chart.position(0)
                let end = 5 + width * chart.position(number)
                ZStack(alignment:.leading) {
                    Rectangle().fill(Ink.line).frame(height:1)
                    Capsule().fill(color.opacity(0.75)).frame(width:abs(end-zero),height:4).offset(x:min(zero,end))
                    Rectangle().fill(Ink.muted).frame(width:1,height:14).offset(x:zero-0.5)
                    Circle().fill(color).frame(width:8,height:8).offset(x:end-4)
                }.frame(height:16)
            }
        }.frame(height:16).accessibilityHidden(true)
    }
}

private typealias EvidenceFields = [String:Any]

private struct ScientificDetails {
    struct Section {
        let title:String
        let lines:[String]
    }
    let receipt:EvidenceFields
    let plan:EvidenceFields
    var sections:[Section] = []

    init(_ receipt:EvidenceFields) {
        self.receipt = receipt
        plan = receipt.object("plan")
        if receipt.string("method",plan.string("method")) == "stratified" { stratified() }
        else if receipt.string("method") == "paired" { paired() }
        else if receipt.string("method") == "coincidence" { coincidence() }
        else { holdout() }
        coverage()
    }

    private func text(_ raw:Any?) -> String {
        if let string = raw as? String {return string}
        if let n = raw as? NSNumber, n.doubleValue.isFinite {return n.doubleValue == 0 ? "0":n.stringValue}
        return "—"
    }

    private func list(_ raw:Any?) -> String {
        (raw as? [Any] ?? []).map{text($0)}.joined(separator:", ")
    }

    private mutating func add(_ title:String, _ lines:[String]) {
        let visible = lines.filter{!$0.isEmpty}
        if !visible.isEmpty {sections.append(Section(title:title,lines:visible))}
    }

    private func groups() -> String {
        let group = plan.object("group"), column = group.string("column")
        if let values = group["values"] as? [Any], values.count == 2 {
            return column+" · A = "+text(values[0])+" · B = "+text(values[1])
        }
        let high = group.string("high") == "gt"
        let threshold = text(group["threshold"])
        return column+" · A "+(high ? "≤ ":"< ")+threshold+" · B "+(high ? "> ":"≥ ")+threshold
    }

    private func pair(_ data:EvidenceFields) -> [String] {
        let means = ["a","b"].map { id -> String in
            let side = data.object(id)
            let stats = "n = "+text(side["n"])+" · "+L("均值")+" "+text(side["mean"])+" · SD "+text(side["sd"])
            let range = "["+text(side["min"])+", "+text(side["max"])+"]"
            return id.uppercased()+" · "+stats+" · "+range+" · "+L("首行")+" "+text(side["firstLine"])
        }
        return means + ["B − A = "+text(data["difference"])+" · SE "+text(data["se"])]
    }

    private mutating func stratified() {
        let levels = plan.objects("strata")
        let names = levels.map { item -> String in
            let cuts = list(item["bins"])
            return item.string("column")+(cuts.isEmpty ? "":" · "+L("分箱切点")+" [a, b) · "+cuts)
        }
        let shared = text(receipt["sharedStrata"]), unmatched = text(receipt["unmatchedStrata"])
        let support = L("共同层")+" "+shared+" · "+L("单侧层")+" "+unmatched
        add(L("分组与分层"),[groups()]+names+[support])
        add(L("总体"),pair(receipt.object("overall")))
        if receipt.int("sharedStrata") > 0 {
            add(L("共同层合并"),pair(receipt.object("matched")))
            let delta = text(receipt["equalWeightDifference"]), error = text(receipt["equalWeightSE"])
            let d = receipt.object("directions")
            let signs = "B > A  "+text(d["positive"])+" · B < A  "+text(d["negative"])+" · B = A  "+text(d["zero"])
            let opposite = L("与总体反向")+" "+text(d["oppositeOverall"])+" · "+L("与等权差反向")+" "+text(d["oppositeEqualWeight"])
            add(L("共同层等权"),["B − A = "+delta+" · SE "+error,signs,opposite])
        }
        add(L("计算假设"),[L("每个共同层权重相同。标准误假定各行独立。")])
        for row in receipt.objects("strata") {
            let fields = zip(levels, row["key"] as? [Any] ?? []).map { item, value in
                item.string("column")+" = "+text(value)
            }
            var flags:[String] = []
            if row.int("aN") == 0 || row.int("bN") == 0 {flags.append(L("单侧层"))}
            let delta = row.double("difference")
            func opposite(_ x:Double) -> Bool { (delta > 0 && x < 0) || (delta < 0 && x > 0) }
            if opposite(receipt.object("overall").double("difference")) {flags.append(L("与总体反向"))}
            if opposite(receipt.double("equalWeightDifference")) {flags.append(L("与等权差反向"))}
            let counts = "n (A / B)  "+text(row["aN"])+" / "+text(row["bN"])
            let means = L("均值")+" (A / B)  "+text(row["aMean"])+" / "+text(row["bMean"])
            let lines = L("首行")+" (A / B)  "+text(row["aLine"])+" / "+text(row["bLine"])
            let diff = "B − A = "+text(row["difference"])+" · SE "+text(row["se"])
            add((fields+flags).joined(separator:" · "),[counts+" · "+means,diff+" · "+lines])
        }
        if receipt.int("omittedStrata") > 0 {
            add(L("未展开的层数"),[text(receipt["omittedStrata"])])
        }
    }

    private mutating func paired() {
        let values = plan["values"] as? [Any] ?? []
        let condition = plan.string("condition")
        let groups = values.count == 2 ? condition+" · A = "+text(values[0])+" · B = "+text(values[1]):condition
        let counts = L("完整配对")+" "+text(receipt["pairs"])+" · "+L("未配对")+" "+text(receipt["unpaired"])
        let units = L("有完整配对的单元")+" "+text(receipt["unitsWithPairs"])
        let direction = "B > A  "+text(receipt["positive"])+" · B < A  "+text(receipt["negative"])+" · B = A  "+text(receipt["zero"])
        let means = L("均值")+" (A / B)  "+text(receipt["aMean"])+" / "+text(receipt["bMean"])
        add(L("配对条件"),[plan.string("unit")+" × "+plan.string("period"), groups, counts, units, direction, means,
            L("每对等权")+" "+text(receipt["difference"]), L("每个单元等权")+" "+text(receipt["equalUnitDifference"])])
        let examples = receipt.objects("proof").map { item -> String in
            let lines = text(item["aLine"])+" / "+text(item["bLine"])
            return lines+" · B − A = "+text(item["difference"])
        }
        add(L("原始行号")+" (A / B)",examples)
    }

    private mutating func coincidence() {
        let rule = plan.string("y")+(plan.string("high") == "gt" ? " > ":" ≥ ")+text(plan["threshold"])
        let scope = plan.string("period")+" × "+plan.string("occasion")
        let requirement = L("不同单元数")+" ("+plan.string("unit")+") ≥ "+text(plan["minimumUnits"])
        let counts = L("高值记录")+" "+text(receipt["highRows"])+" / "+text(receipt["usedRows"])
        let periods = L("出现高值的周期")+" "+text(receipt["highPeriods"])+" / "+text(receipt["periods"])
        let peak = L("最大同步单元数")+" "+text(receipt["maxSimultaneousUnits"])
        add(L("同步条件"),[rule, scope, requirement, counts, periods, peak])
        add(L("原始行号"),receipt.objects("proof").map { item in
            L("不同单元数")+" "+text(item["highUnits"])+" · "+list(item["lines"])
        })
    }

    private func splitRules() -> [String] {
        let rule = plan.object("split"), actual = receipt.object("split")
        let field = rule.string("column")
        var lines:[String] = []
        switch rule.string("mode") {
        case "group": lines.append(L("验证集")+" · "+field+" ∈ {"+list(rule["heldOut"])+"}")
        case "time":
            let cutoff = text(actual["cutoff"] ?? rule["cutoff"])
            lines.append(L("训练集")+" · "+field+" < "+cutoff)
            lines.append(L("验证集")+" · "+field+" ≥ "+cutoff)
        default:
            lines.append(L("按筛选后文件顺序切分"))
            if actual["trainThroughRow"] != nil {lines.append(L("训练集")+" · 1 … "+text(actual["trainThroughRow"]))}
        }
        if rule["trainFraction"] != nil {lines.append(L("训练比例")+" "+text(rule["trainFraction"]))}
        return lines
    }

    private func errors(_ sample:EvidenceFields) -> String {
        let mae = text(sample["mae"]), rmse = text(sample["rmse"]), r2 = text(sample["r2"])
        return "MAE "+mae+" · RMSE "+rmse+" · R² "+r2
    }

    private mutating func holdout() {
        let fit = receipt.object("estimator").isEmpty ? receipt.object("model"):receipt.object("estimator")
        let variables = "x = "+plan.string("x")+" · y = "+plan.string("y")
        let equation = "ŷ = β₀ + β₁x · β₀ = "+text(fit["intercept"])+" · β₁ = "+text(fit["slope"])
        add(L("留出验证"),[variables,equation]+splitRules())
        for (key,name) in [("train",L("训练集")),("validation",L("验证集"))] {
            let sample = receipt.object(key)
            let firstLast = L("首行")+" "+text(sample["firstLine"])+" · "+L("末行")+" "+text(sample["lastLine"])
            let averages = "x̄ = "+text(sample["xMean"])+" · ȳ = "+text(sample["yMean"])
            let bounds = "x ∈ ["+text(sample["xMin"])+", "+text(sample["xMax"])+"]"
            add(name+" · n = "+text(sample["n"]),[errors(sample),L("偏差（预测减实测）")+" "+text(sample["bias"]),averages+" · "+bounds,firstLast])
        }
        let baseline = receipt.object("baseline"), drift = receipt.object("drift")
        add(L("训练均值基线"),["ŷ = "+text(baseline["constant"]),errors(baseline),
                               "ΔRMSE ("+L("验证减基线")+") "+text(drift["rmseMinusBaseline"])])
        let shift = "Δx̄ = "+text(drift["xMeanShift"])+" · Δȳ = "+text(drift["yMeanShift"])
        let ratio = "RMSE ("+L("验证集")+" / "+L("训练集")+") "+text(drift["rmseRatio"])
        let extreme = L("最大绝对误差")+" "+text(drift["largestAbsoluteError"])+" · "+L("原始行号")+" "+text(drift["largestErrorLine"])
        add(L("验证减训练"),[shift,ratio,L("超出训练范围的行数")+" "+text(drift["outsideTrainX"]),extreme])
    }

    private mutating func coverage() {
        let audit = receipt.object("audit")
        let operators = ["eq":"=","ne":"≠","gt":">","gte":"≥","lt":"<","lte":"≤"]
        let filters = plan.objects("filters").map { row in
            row.string("column")+" "+(operators[row.string("op")] ?? "—")+" "+text(row["value"])
        }
        var lines = [filters.joined(separator:" "+L("且")+" ")]
        let rows = L("数据行数")+" "+text(audit["rows"])+" · "+L("匹配记录数")+" "+text(audit["selectedRows"])
        lines.append(rows+" · "+L("有效记录")+" "+text(audit["usedRows"]))
        let filtered = L("筛除行数")+" "+text(audit["filteredRows"])+" · "+L("缺失")+" "+text(audit["missingRows"])
        lines.append(filtered+(audit.int("otherGroupRows") > 0 ? " · "+L("其他组")+" "+text(audit["otherGroupRows"]):""))
        if audit.int("missingFilterRows") > 0 {
            lines.append(L("筛选字段缺失")+" "+text(audit["missingFilterRows"]))
        }
        let missing = audit.object("missingByColumn")
        if !missing.isEmpty {lines.append(L("缺失")+" · "+missing.keys.sorted().map{$0+" "+text(missing[$0])}.joined(separator:", "))}
        if !plan.string("unit").isEmpty {
            lines.append(plan.string("unit")+" · n = "+text(audit["unitCount"])+" · "+L("同一单元的重复行")+" "+text(audit["repeatedUnitRows"]))
        }
        add(L("数据范围"),lines)
        add(L("数据来源"),[receipt.string("filename"),L("原始行号从 1 开始，包含表头。"),"SHA-256 "+receipt.string("sha256")])
    }
}
