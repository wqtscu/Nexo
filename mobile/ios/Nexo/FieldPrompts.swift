import Foundation

// Prompts guide the writer. Neither their labels nor examples enter a saved record.
enum CaptureTemplate: String, CaseIterable {
    case experiment = "实验观察"
    case anomaly = "异常排查"
    case meeting = "组会猜想"
    case conference = "学术会议"

    var symbol: String {
        switch self {
        case .experiment: "flask"
        case .anomaly: "waveform.path.ecg"
        case .meeting: "bubble.left.and.bubble.right"
        case .conference: "person.wave.2"
        }
    }

    var summary: String {
        switch self {
        case .experiment: "记下操作与变化"
        case .anomaly: "对比异常和正常样品"
        case .meeting: "留下分歧与验证办法"
        case .conference: "把报告线索带回项目"
        }
    }

    var prompts: (title: String, observation: String, reason: String, next: String) {
        switch self {
        case .experiment:
            ("这次做了什么？", "改了哪一步？样品有什么变化？",
             "当时为什么这样做？有什么例外？", "下次怎样复现？提醒新人留意什么？")
        case .anomaly:
            ("哪里不对劲？", "异常从哪一步开始？与平时相差多少？",
             "怀疑哪个条件？哪些样品没出现异常？", "怎样只改一个条件来排查？")
        case .meeting:
            ("会上提出了什么猜想？", "谁看到了什么现象？",
             "谁提出了不同解释？各有什么依据？", "什么结果能区分这两种解释？")
        case .conference:
            ("会议与场次", "报告人提出了什么观点？展示了什么证据？",
             "这和手头的项目有什么关联？条件有何不同？", "下一步查什么，或联系哪位报告人？")
        }
    }
}

enum RecordField: String {
    case title = "标题", project = "项目或批次", observation = "观察", reason = "判断依据", next = "下一步"

    var question: String {
        switch self {
        case .title: "怎样快速找到这条记录？"
        case .observation: "当时做了什么，实际看到了什么？"
        case .reason: "哪些现象让你这样判断？还有其他解释吗？"
        case .next: "做哪个对照能验证或推翻这个判断？"
        case .project: "属于哪个项目或批次？方便下次接着查。"
        }
    }
}

extension FieldRecord {
    var projectKey: String { project.trimmingCharacters(in: .whitespacesAndNewlines) }

    var missingField: RecordField? {
        if observation.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return .observation }
        if reason.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return .reason }
        if next.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return .next }
        if projectKey.isEmpty { return .project }
        return nil
    }

    var defaultQuestion: DesktopQuestion {
        switch missingField {
        case .observation, .reason, .title: .compare
        case .next: .challenge
        case .project, nil: .test
        }
    }
}

// Keep the instruction outside the nine-line evidence block. Never lift text
// from a note (including its proposed next step) into an instruction.
enum DesktopQuestion: String, CaseIterable {
    case compare = "核对条件"
    case challenge = "寻找反例"
    case test = "设计验证"
    case history = "回查项目"

    var prompt: String {
        switch self {
        case .compare: "请核对记录与所附数据的批次、工位和测试条件。哪些结果可以直接比较？还有哪些差异会影响判断？"
        case .challenge: "请在所附证据中找出不符合这条判断的样品。哪些反例会改变结论？还缺什么证据？"
        case .test: "请列出两种可能的解释，设计一个能区分它们的对照，并说明什么结果会推翻原来的猜想。"
        case .history: "只查桌面当前项目已授权的实验记录。找出与这次判断相关的旧观察和反例，注明记录名称与版本，给出下一步对照。"
        }
    }

    func request(for entry: FieldRecord) -> String {
        entry.plainText + "\n\n" + prompt
    }
}

struct FieldProject: Identifiable {
    let id: String
    let entries: [FieldRecord]
    var title: String { id.isEmpty ? "未归档" : id }
    var pendingCount: Int { entries.filter { !$0.reviewed }.count }

    static func groups(in entries: [FieldRecord]) -> [FieldProject] {
        // Preserve notebook order, including ties, and match only exact project names.
        let groups = Dictionary(grouping: entries, by: \.projectKey)
        var seen = Set<String>()
        return entries.compactMap { entry in
            let key = entry.projectKey
            guard seen.insert(key).inserted, let records = groups[key] else { return nil }
            return FieldProject(id: key, entries: records)
        }
    }
}
