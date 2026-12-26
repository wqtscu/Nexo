import SwiftUI

struct MeasurementEvidence: View {
    let receipt: [String:Any]

    var body: some View {
        DisclosureGroup {
            VStack(alignment:.leading,spacing:10) {
                Text(verbatim:receipt.string("filename")+" · "+L("数据行数")+" "+String(receipt.int("rows")))
                    .fontWeight(.medium)
                if let stages=receipt["steps"] as? [String], !stages.isEmpty {
                    Text(verbatim:stages.joined(separator:"\n")).font(.caption.monospaced())
                }
                ForEach(Array(receipt.objects("metrics").enumerated()), id: \.offset) { _, metric in
                    let key = metric.string("key")
                    let steps = CalculationStep.describe(metric, result:receipt.object("values")[key],
                                                         grouped:receipt["grouped"] as? Bool == true)
                    VStack(alignment:.leading,spacing:6) {
                        ForEach(Array(steps.enumerated()),id:\.offset) { _, step in
                            VStack(alignment:.leading,spacing:3) {
                                Text(verbatim:step.title).fontWeight(.medium)
                                if !step.filters.isEmpty { Text(verbatim:step.filters) }
                                if !step.audit.isEmpty { Text(verbatim:step.audit).foregroundStyle(Ink.muted) }
                            }.padding(.leading,CGFloat(step.depth)*14)
                        }
                    }
                }
                Text(verbatim:"SHA-256 "+receipt.string("sha256")).font(.caption.monospaced())
                    .foregroundStyle(Ink.muted).fixedSize(horizontal:false,vertical:true)
            }.frame(maxWidth:.infinity,alignment:.leading).padding(.vertical,6).textSelection(.enabled)
        } label: {
            Label(L("计算依据"),systemImage:"function")
        }.font(.caption).tint(Ink.muted).accessibilityIdentifier("chat.measurements.details")
    }
}

// Describe the stored calculation, never recompute from a rounded display value.
// Each operand has its own scope, valid count and source row.
struct CalculationStep {
    let title: String
    let filters: String
    let audit: String
    let depth: Int

    static func describe(_ metric:[String:Any], result:Any? = nil, grouped:Bool = false,
                         name:String = "", depth:Int = 0) -> [Self] {
        let op = metric.string("op")
        let rawRows = grouped && metric.string("source") == "rows"
        let useGroups = grouped && !rawRows
        let left = name.isEmpty ? "A":name+".1"
        let right = name.isEmpty ? "B":name+".2"
        let label = name.isEmpty ? metric.string("key"):name
        let operation:String
        switch op {
        case "difference": operation = left+" − "+right
        case "ratio": operation = left+" ÷ "+right
        case "percent": operation = "100 × "+left+" ÷ "+right
        case "percent_change": operation = "100 × ("+left+" − "+right+") ÷ "+right
        case "per_mille": operation = "1000 × "+left+" ÷ "+right
        default: operation = aggregate(metric,grouped:useGroups)
        }
        let value = (result as? NSNumber) ?? (metric["value"] as? NSNumber)
        let source = rawRows ? L("原始数据"):""
        let title = [label,source,operation].filter{!$0.isEmpty}.joined(separator:" · ") +
            (value.map{" = "+$0.stringValue} ?? "")
        let filters = scope(metric)
        let audit = counts(metric,unfiltered:filters.isEmpty,grouped:useGroups)
        var steps = [Self(title:title,filters:filters,audit:audit,depth:depth)]
        if ["difference","ratio","percent","percent_change","per_mille"].contains(op) {
            for (side,alias) in [("left",left),("right",right)] {
                let operand = metric.object(side)
                if !operand.isEmpty {
                    steps += describe(operand,grouped:useGroups,name:alias,depth:depth+1)
                }
            }
        }
        return steps
    }

    private static func column(_ name:String) -> String {
        "["+name.replacingOccurrences(of:"]",with:"]]")+"]"
    }

    private static func aggregate(_ metric:[String:Any], grouped:Bool) -> String {
        let op = metric.string("op")
        if op == "count" { return L("数据行数") }
        if op == "nearest_rank" {
            guard let p = metric["p"] as? NSNumber, let n = metric["valid"] as? NSNumber,
                  let rank = metric["rank"] as? NSNumber else {return "—"}
            let sorted = column(metric.string("column"))+" ↑ (x₁ … xₙ)"
            let formula = "k = ⌈"+p.stringValue+" × "+n.stringValue+"⌉ = "+rank.stringValue
            return sorted+" · "+formula+" · x["+rank.stringValue+"]"
        }
        if ["slope","intercept","paired_count"].contains(op) {
            guard let names = metric["columns"] as? [String], names.count == 2 else {return "—"}
            let x = column(names[0]), y = column(names[1])
            if op == "paired_count" {return L("有效记录")+" ("+x+", "+y+")"}
            let term = op == "slope" ? L("斜率")+" β₁":L("截距")+" β₀"
            return "OLS · "+y+" = β₀ + β₁ × "+x+" · "+term
        }
        if ["max_change","max_decrease","mean_abs_change"].contains(op) {
            let source = "x = "+column(metric.string("column"))+" · "
            switch op {
            case "max_decrease": return source+L("最大值")+" (xᵢ₋₁ − xᵢ)"
            case "mean_abs_change": return source+L("均值")+" |xᵢ − xᵢ₋₁|"
            default: return source+L("最大值")+" (xᵢ − xᵢ₋₁)"
            }
        }
        if op == "duplicates" || op == "unique_count" {
            let names = (metric["columns"] as? [String] ?? []).map(column)
            let label = op == "duplicates" ? L("重复行数（不含首次出现）"):L("不同组合数")
            return label+" · "+names.joined(separator:", ")
        }
        let label:String
        switch op {
        case "missing": label = L("缺失值数")
        case "distinct": label = L("不同值数")
        case "min","argmin": label = L("最小值")
        case "max","argmax": label = L("最大值")
        case "mean": label = L("均值")
        case "median": label = L("中位数")
        case "sum": label = L("总和")
        case "stdev": label = L("样本标准差")
        case "pstdev": label = L("总体标准差")
        case "first": label = L("首个有效值")
        case "last": label = L("末个有效值")
        default: label = op
        }
        var title = label+" "+column(metric.string("column"))
        let by = metric.string("by")
        if !by.isEmpty {
            let position = grouped ? L("分组序号（按首次出现排序）"):L("数据序号")
            title += " → " + (by == "$record" ? position:column(by))
        }
        return title
    }

    private static func condition(_ rule:[Any]) -> String {
        guard rule.count == 3, let field = rule[0] as? String, let op = rule[1] as? String else {return "—"}
        let lhs = column(field)
        if op == "missing" {return lhs+" "+L("缺失")}
        if op == "present" {return lhs+" "+L("非空")}
        let rhs:String
        if let target = rule[2] as? [String:Any], let key = target["column"] as? String {rhs = column(key)}
        else if let text = rule[2] as? String {rhs = "“"+text+"”"}
        else if let value = rule[2] as? NSNumber {rhs = value.stringValue}
        else if rule[2] is NSNull {rhs = L("缺失")}
        else {rhs = "—"}
        let symbol = ["!=":"≠",">=":"≥","<=":"≤"][op] ?? op
        return lhs+" "+symbol+" "+rhs
    }

    private static func scope(_ metric:[String:Any]) -> String {
        var terms = (metric["where"] as? [[Any]] ?? []).map(condition)
        let alternatives = (metric["any"] as? [[Any]] ?? []).map(condition)
        if !alternatives.isEmpty {
            let group = alternatives.joined(separator:" "+L("或")+" ")
            terms.append(alternatives.count > 1 && !terms.isEmpty ? "("+group+")":group)
        }
        return terms.joined(separator:" "+L("且")+" ")
    }

    private static func counts(_ metric:[String:Any], unfiltered:Bool, grouped:Bool) -> String {
        var details:[String] = []
        if metric["matched"] is NSNumber {
            let scope = unfiltered ? L("全部记录"):L("匹配记录数")
            details.append(scope+" "+String(metric.int("matched")))
        }
        if metric["valid"] is NSNumber {
            let paired = ["slope","intercept","paired_count"].contains(metric.string("op"))
            details.append(L("有效记录")+(paired ? " (x, y) ":" ")+String(metric.int("valid")))
        }
        let tie = metric.string("tie")
        if metric["ties"] is NSNumber {details.append(L("极值记录数")+" "+String(metric.int("ties")))}
        if metric.int("ties") > 1 || !tie.isEmpty {
            if !tie.isEmpty {details.append(L("并列时取最小值")+" "+column(tie))}
            details.append(L("同值时取文件中首条"))
        }
        if metric["record"] is NSNumber {
            let position = grouped ? L("分组序号（按首次出现排序）"):L("数据序号（从首条非空记录起）")
            details.append(position+" "+String(metric.int("record")))
        }
        return details.joined(separator:" · ")
    }
}
