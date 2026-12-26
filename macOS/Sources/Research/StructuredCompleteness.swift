import Foundation

// Advisory only. Missing information is not a failed save, and these rules
// never fill values, assert independent replication, or interpret measurements.
struct StructuredCompletenessHint: Identifiable, Equatable {
    let id: String
    let title: String
    let detail: String
}

enum StructuredCompleteness {
    static func missing(_ value: Any?) -> Bool {
        guard let value, !(value is NSNull) else { return true }
        if let text = value as? String { return text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
        return false // A measured zero remains data.
    }
    static func hints(payload: [String: Any]) -> [StructuredCompletenessHint] {
        guard let experiment = payload["structuredExperiment"] as? [String: Any], !experiment.isEmpty else { return [] }
        let fields = experiment["fields"] as? [String: Any] ?? [:]
        let steps = experiment["steps"] as? [[String: Any]] ?? []
        let domain = experiment["domain"] as? String ?? "general"
        let status = payload["status"] as? String ?? "planned"
        let executed = ["running", "complete", "failed"].contains(status)
        let types = Set(steps.compactMap { $0["type"] as? String })
        var hints: [StructuredCompletenessHint] = []
        func add(_ id: String, _ title: String, _ detail: String) {
            hints.append(StructuredCompletenessHint(id: id, title: title, detail: detail))
        }
        if missing(experiment["sampleId"]) {
            add("sample", "样品编号", "有编号时更容易把数据追溯到样品；尚未确定可以留空。")
        }
        if executed && missing(payload["experimentDate"]) {
            add("date", "实验日期", "有助于核对仪器文件和实验先后；不知道实际日期时不要填成今天。")
        }
        let replicate = experiment["replicateKind"] as? String ?? "unknown"
        if replicate != "unknown" && missing(experiment["experimentalUnitId"]) {
            add("unit", "独立实验单元编号", "重复类型会按你的声明保存，但缺少单元编号时不能据此核实独立样本数。")
        }
        if executed || !steps.isEmpty {
            if domain == "battery" && missing(fields["activeMaterial"]) {
                add("material", "活性材料", "比较不同电池时需要知道材料是否相同；未知时仍可保存和查看原数据。")
            }
            if domain == "corrosion" {
                if missing(fields["alloy"]) { add("material", "金属 / 合金", "有助于解释材料之间的差异；不从文件名或文献猜测材料。") }
                if !types.isDisjoint(with: ["immerse", "polarization"]) && missing(fields["medium"]) {
                    add("medium", "腐蚀介质", "介质会影响结果比较；不确定的配方或浓度可先留空。")
                }
                if !types.isDisjoint(with: ["weigh", "polarization"]) && missing(fields["exposedArea"]) {
                    add("area", "暴露面积（按需）", "如需按面积归一化，需补充实际暴露面积；未记录时保留原始量。")
                }
            }
            if domain == "battery" && types.contains("cycle") && missing(fields["activeMass"]) {
                add("mass", "活性物质质量（按需）", "如需比较 mAh/g，需补充实际活性物质质量；未记录时仍可使用 mAh。")
            }
        }
        let rules: [String: (String, [(String, String)])] = [
            "cycle": ("恒流充放电", [("current", "电流"), ("voltageMin", "下限电压"), ("voltageMax", "上限电压")]),
            "cv": ("循环伏安", [("scanRate", "扫速"), ("voltageMin", "电压下限"), ("voltageMax", "电压上限")]),
            "eis": ("阻抗谱", [("frequencyMin", "最低频率"), ("frequencyMax", "最高频率"), ("amplitude", "扰动幅值")]),
            "immerse": ("浸泡", [("duration", "时长"), ("temperature", "温度")]),
            "polarization": ("极化测试", [("scanRate", "扫速"), ("potentialMin", "起始电位"), ("potentialMax", "终止电位"), ("referenceElectrode", "参比电极")]),
            "heat": ("加热 / 干燥", [("temperature", "温度"), ("duration", "时长")]),
            "weigh": ("称量", [("massBefore", "测试前质量"), ("massAfter", "测试后质量")]),
            "measure": ("测量", [("method", "方法"), ("instrument", "仪器 / 编号")])
        ]
        for (index, step) in steps.enumerated() {
            guard let type = step["type"] as? String, let rule = rules[type] else { continue }
            let values = step["values"] as? [String: Any] ?? [:]
            let absent = rule.1.filter { missing(values[$0.0]) }.map { $0.1 }
            if !absent.isEmpty {
                add("step.\(index)", "第 \(index + 1) 步 · \(rule.0)", "\(absent.joined(separator: "、"))未记录。按实际掌握的信息补充即可，不会把项目条件自动当成本步骤参数。")
            }
        }
        return hints
    }
}
