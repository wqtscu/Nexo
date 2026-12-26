import SwiftUI

struct MarketModelSettings: View {
    @EnvironmentObject private var model: WorkspaceModel
    let ref: [String: Any]
    let saved: () -> Void
    @State private var configuration: [String:Any] = [:]
    @State private var fields: [String:String] = [:]
    @State private var files: [String:String] = [:]
    @State private var flags: [String:Bool] = [:]
    @State private var busy = true
    @State private var issue = ""

    var body: some View {
        VStack(alignment:.leading,spacing:14) {
            Text(L("配置模型")).font(.headline)
            if busy { ProgressView().controlSize(.small) }
            WorkflowInputFields(ports:configuration.object("ports"),fields:$fields,files:$files,flags:$flags,
                                configuredFiles:configuration.object("files"))
            if !issue.isEmpty { Text(issue).font(.caption).foregroundStyle(.orange).textSelection(.enabled) }
            HStack {
                Button(L("清除配置")) { submit(clear:true) }
                    .disabled(configuration.object("parameters").isEmpty && configuration.object("files").isEmpty)
                Spacer()
                Button(L("保存配置")) { submit(clear:false) }.buttonStyle(StudioButton(primary:true))
                    .disabled(configuration.isEmpty || (fields.values.allSatisfy(\.isEmpty) && files.isEmpty))
            }
        }.padding(18).frame(width:365).disabled(busy)
            .task {
                defer { busy = false }
                do {
                    configuration = try await model.call("marketModelConfiguration", ["ref":ref])
                    fields = configuration.object("parameters").compactMapValues { $0 as? String }
                } catch { issue = error.localizedDescription }
            }
    }

    private func submit(clear: Bool) {
        busy = true
        Task {
            defer { busy = false }
            do {
                _ = try await model.call("marketConfigureModel", ["ref":ref,"clear":clear,
                    "parameters":clear ? [:] : fields.filter { !$0.value.isEmpty }, "files":clear ? [:] : files])
                saved()
            } catch { issue = error.localizedDescription }
        }
    }
}
