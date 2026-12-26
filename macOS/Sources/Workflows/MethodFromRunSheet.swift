import SwiftUI

struct MethodFromRunSheet: View {
    @EnvironmentObject private var model: WorkspaceModel
    let sessionID: String
    let messageID: String
    let cancel: () -> Void
    let open: ([String:Any]) -> Void
    @State private var info: [String:Any] = [:]
    @State private var name = ""
    @State private var identifier = "local/method-" + UUID().uuidString.lowercased().prefix(8)
    @State private var fixed: Set<String> = []
    @State private var requestID = UUID().uuidString
    @State private var busy = false
    @State private var issue = ""
    @State private var showsDetails = false

    var body: some View {
        VStack(alignment:.leading,spacing:12) {
            Text(L("用这次分析建立方法")).font(.title2.bold())
            if !info.isEmpty {
                LabeledContent(L("方法名称")) {
                    TextField("", text: $name).textFieldStyle(.roundedBorder)
                }
                ScrollView {
                    VStack(alignment:.leading,spacing:12) {
                        if info["limitedHistory"] as? Bool == true {
                            Text(L("旧记录仅能还原已记录的工具，缺少来源的输入将在下次运行时提供。")).font(.caption).foregroundStyle(Ink.muted)
                        }
                        let inputs = info.objects("inputs")
                        let eachRun = inputs.filter { $0["value"] == nil }
                        if !eachRun.isEmpty {
                            VStack(alignment: .leading, spacing: 4) {
                                Text(L("每次提供")).font(.subheadline.weight(.semibold))
                                Text(eachRun.map { L($0.string("label")) }.joined(separator: " · "))
                                    .font(.callout).fixedSize(horizontal: false, vertical: true)
                            }
                        }
                        let options = inputs.filter { $0["value"] != nil }
                        if !options.isEmpty {
                            VStack(alignment: .leading, spacing: 7) {
                                Text(L("固定参数（选填）")).font(.subheadline.weight(.semibold))
                                ForEach(Array(options.enumerated()), id: \.offset) { _, input in
                                    if let value = input["value"] {
                                        let key = input.string("key")
                                        Toggle(isOn: Binding(get: { fixed.contains(key) }, set: { on in
                                            if on { fixed.insert(key) } else { fixed.remove(key) }
                                        })) {
                                            Text(L(input.string("label")) + " · " + Self.display(value))
                                        }
                                    }
                                }
                                Text(L("分享包包含勾选的值和验收样例。其余参数在运行时填写。"))
                                    .font(.caption).foregroundStyle(Ink.muted)
                            }
                        }
                        Divider()
                        DisclosureGroup(L("标识与来源版本"), isExpanded: $showsDetails) {
                            VStack(alignment: .leading, spacing: 8) {
                                LabeledContent(L("作者/方法标识")) { TextField("lab/method", text: $identifier) }
                                ForEach(Array(info.objects("steps").enumerated()), id: \.offset) { _, step in
                                    let ref = step.object("ref")
                                    DisclosureGroup(step.string("title") + " · v" + ref.string("version")) {
                                        VStack(alignment: .leading, spacing: 4) {
                                            Text(ref.string("id")).font(.caption.monospaced())
                                            ForEach(Array((step["trace"] as? [String] ?? []).enumerated()), id: \.offset) { _, title in
                                                Text(title)
                                            }
                                        }.font(.caption).frame(maxWidth: .infinity, alignment: .leading)
                                    }
                                }
                            }.padding(.top, 4)
                        }.accessibilityIdentifier("method.identity")
                    }.padding(.vertical,4).frame(maxWidth: .infinity, alignment: .leading)
                }
            } else if issue.isEmpty { ProgressView() }
            if !issue.isEmpty { Text(issue).font(.callout).foregroundStyle(.orange).textSelection(.enabled) }
            HStack {
                Button(L("取消")) { cancel() }.disabled(busy)
                Spacer()
                if info.isEmpty && !issue.isEmpty {Button(L("重试")) {Task {await load()}}}
                Button(L("建立方法草稿")) { Task {await create()} }
                    .buttonStyle(StudioButton(primary:true)).disabled(busy || info.isEmpty || name.isEmpty)
                    .accessibilityIdentifier("method.createDraft")
            }
        }.padding(10).frame(maxWidth:.infinity).frame(height:290).task {await load()}
    }

    private static func display(_ value:Any)->String {
        guard JSONSerialization.isValidJSONObject([value]),
              let data=try? JSONSerialization.data(withJSONObject:value,options:[.fragmentsAllowed,.sortedKeys]) else {return "—"}
        return (value as? String) ?? String(decoding:data,as:UTF8.self)
    }

    private func load() async {
        do {
            info=try await model.call("marketMethodPreview",["id":sessionID,"messageId":messageID])
            name=L(info.string("title")); issue=""
        } catch {issue=error.localizedDescription}
    }

    private func create() async {
        guard !busy else {return}
        guard !identifier.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            showsDetails = true
            issue = L("请输入方法标识")
            return
        }
        busy=true; defer{busy=false}
        do {
            let result=try await model.call("marketCreateMethod",["id":sessionID,"messageId":messageID,"title":name,
                "inChat":true,"identifier":identifier,"fixedInputs":fixed.sorted(),"requestId":requestID],timeout:240)
            open(result.object("session"))
        } catch { issue = error.localizedDescription; showsDetails = true }
    }
}
